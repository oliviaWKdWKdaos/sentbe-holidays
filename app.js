// Sentbe Holiday Calendar — frontend only, two data sources merged at runtime.
const SHEET_ID = "1XJ4O_N506Y5lzbdWDWcIMtbmzaTDAPicSuxsVizFMAE";

// SHA-256 hash of the shared access password. Plaintext is never in the source.
// This is a soft gate — sufficient to keep out casual visitors, not a real cryptographic barrier.
const PASSWORD_HASH = "e940a24b9e85c7a400ff6e7b470f54ab4ac79f49ad3d6b22d801227bc2489be0";

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// Country roster from Sentbe's sheet.
//   code = Nager.Date API code (null = sheet-only)
//   iso  = ISO 3166-1 alpha-2, used for flag emoji rendering
const COUNTRIES = [
  { name: "Australia",    iso: "AU", code: "AU" },
  { name: "Bangladesh",   iso: "BD", code: "BD" },
  { name: "Cambodia",     iso: "KH", code: null },
  { name: "Canada",       iso: "CA", code: "CA" },
  { name: "China",        iso: "CN", code: "CN" },
  { name: "EU",           iso: "EU", code: null },
  { name: "Hong Kong",    iso: "HK", code: "HK", sheetName: "HongKong" },
  { name: "India",        iso: "IN", code: null },
  { name: "Indonesia",    iso: "ID", code: "ID" },
  { name: "Japan",        iso: "JP", code: "JP" },
  { name: "Kazakhstan",   iso: "KZ", code: "KZ" },
  { name: "Korea",        iso: "KR", code: "KR" },
  { name: "Kyrgyzstan",   iso: "KG", code: null },
  { name: "Malaysia",     iso: "MY", code: null },
  { name: "Mongolia",     iso: "MN", code: "MN" },
  { name: "Myanmar",      iso: "MM", code: null },
  { name: "Nepal",        iso: "NP", code: null },
  { name: "New Zealand",  iso: "NZ", code: "NZ", sheetName: "New-Zealand" },
  { name: "Nigeria",      iso: "NG", code: "NG" },
  { name: "Pakistan",     iso: "PK", code: null },
  { name: "Philippines",  iso: "PH", code: "PH" },
  { name: "Singapore",    iso: "SG", code: "SG" },
  { name: "South Africa", iso: "ZA", code: "ZA", sheetName: "South-Africa" },
  { name: "Sri Lanka",    iso: "LK", code: null, sheetName: "Sri-Lanka" },
  { name: "Taiwan",       iso: "TW", code: null },
  { name: "Tajikistan",   iso: "TJ", code: null },
  { name: "Thailand",     iso: "TH", code: null },
  { name: "Turkey",       iso: "TR", code: "TR" },
  { name: "UK",           iso: "GB", code: "GB" },
  { name: "Ukraine",      iso: "UA", code: "UA" },
  { name: "US",           iso: "US", code: "US" },
  { name: "Uzbekistan",   iso: "UZ", code: null },
  { name: "Vietnam",      iso: "VN", code: "VN" },
];

const COUNTRY_BY_NAME = Object.fromEntries(COUNTRIES.map(c => [c.name, c]));

function flagImg(iso, height = 18) {
  if (!iso) return "";
  // flagcdn.com — free, no API key. Uses width-keyed URLs: w20, w40, w80, w160 ...
  const w = height * 4 / 3; // 4:3 aspect
  const pick = sizes => sizes.find(s => s >= w * 2) || sizes[sizes.length - 1];
  const px1x = pick([20, 40, 80, 160, 320]);
  const px2x = pick([40, 80, 160, 320, 640]);
  const iso2 = iso.toLowerCase();
  return `<img class="flag-img" src="https://flagcdn.com/w${px1x}/${iso2}.png" srcset="https://flagcdn.com/w${px2x}/${iso2}.png 2x" alt="${iso}" height="${height}" loading="lazy" />`;
}

function flagText(iso) {
  // for plain-text contexts like <option> and title tooltips
  if (!iso) return "";
  return iso.toUpperCase().split("").map(ch => String.fromCodePoint(0x1F1E6 + ch.charCodeAt(0) - 65)).join("");
}

// Map Sheet's country label → our canonical name
const SHEET_TO_CANONICAL = Object.fromEntries(
  COUNTRIES.map(c => [c.sheetName || c.name, c.name])
);

const STATUS_KEYWORDS = {
  none:    /\bno\s+processing\b|\bno\s+bank\s+processing\b/i,
  limited: /limited|delay|suspend|conditional|above\s|only|available:|not\s+available/i,
};

function classifyStatus(text) {
  if (!text) return "normal";
  if (STATUS_KEYWORDS.none.test(text) && !/normal/i.test(text)) return "none";
  if (STATUS_KEYWORDS.limited.test(text)) return "limited";
  if (STATUS_KEYWORDS.none.test(text)) return "limited"; // mixed (e.g. "Normal ... No processing for high amount")
  return "normal";
}

// --- Google Sheets gviz JSON fetch ---
async function fetchSheet(sheetName, headerRows = 1) {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(sheetName)}&headers=${headerRows}`;
  const res = await fetch(url);
  const text = await res.text();
  const json = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
  if (!json.table) return { cols: [], rows: [] };
  return {
    cols: json.table.cols.map(c => c.label || ""),
    rows: json.table.rows.map(r => (r.c || []).map(cell => cell ? (cell.f ?? cell.v) : null)),
  };
}

async function loadSentbeStatus() {
  const { rows } = await fetchSheet("[INDEX] Sentbe Status");
  const map = {};
  for (const row of rows) {
    const country = (row[1] || "").trim();
    const status = (row[2] || "").trim();
    if (!country) continue;
    const canonical = SHEET_TO_CANONICAL[country] || country;
    map[canonical] = status;
  }
  return map;
}

// Parse the wide "Public Holiday List" sheet for countries that have no Nager API support.
// Layout: repeating 7-column blocks (Country, Day, Date, Holiday Name, Type, Comments, blank).
async function loadSheetHolidays(missingCountries, year) {
  const { cols, rows } = await fetchSheet("Public Holiday List");
  const want = new Set(missingCountries.map(c => c.sheetName || c.name));
  const wantSheetToCanonical = Object.fromEntries(
    missingCountries.map(c => [c.sheetName || c.name, c.name])
  );

  // Block starts: column where label == "Country" AND next col label == "Day"
  const blockStarts = [];
  for (let i = 0; i < cols.length - 1; i++) {
    if (/^count?ry$/i.test((cols[i] || "").trim()) && /^day$/i.test((cols[i+1] || "").trim())) {
      blockStarts.push(i);
    }
  }

  const out = [];
  for (const start of blockStarts) {
    // Identify the country of this block from any non-empty row
    let blockCountry = null;
    for (const row of rows) {
      const v = row[start];
      if (v && typeof v === "string" && v.trim()) { blockCountry = v.trim(); break; }
    }
    if (!blockCountry || !want.has(blockCountry)) continue;
    const canonical = wantSheetToCanonical[blockCountry];

    for (const row of rows) {
      const country = row[start];
      const date = row[start + 2];
      const name = row[start + 3];
      const type = row[start + 4];
      if (!country || !name || !date) continue;
      // Sheet uses "x" to mark non-national/non-applicable rows; everything else (any spelling of National/Public Holiday) is in scope
      if (/^\s*x\s*$/i.test(String(type || ""))) continue;

      const isoDate = parseFlexibleDate(date, year);
      if (!isoDate || !isoDate.startsWith(String(year))) continue;
      out.push({ country: canonical, date: isoDate, name: String(name).trim() });
    }
  }
  return dedupe(out);
}

function dedupe(items) {
  const seen = new Set();
  return items.filter(it => {
    const key = `${it.country}|${it.date}|${it.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseFlexibleDate(value, fallbackYear) {
  if (!value) return null;
  const s = String(value).trim();

  // ISO already (YYYY-MM-DD) or M/D/YYYY
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) return `${mdy[3]}-${String(mdy[1]).padStart(2,"0")}-${String(mdy[2]).padStart(2,"0")}`;

  // "Jan 01", "January 01"
  const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  const m = s.toLowerCase().match(/([a-z]+)\s+(\d{1,2})/);
  if (m) {
    const mi = months.findIndex(x => m[1].startsWith(x));
    if (mi >= 0) {
      return `${fallbackYear}-${String(mi+1).padStart(2,"0")}-${String(m[2]).padStart(2,"0")}`;
    }
  }
  // Date object from gviz returns "Date(YYYY,MM,DD)"
  const dt = s.match(/Date\((\d+),(\d+),(\d+)\)/);
  if (dt) return `${dt[1]}-${String(+dt[2]+1).padStart(2,"0")}-${String(dt[3]).padStart(2,"0")}`;
  return null;
}

// --- Nager.Date API ---
async function loadNagerHolidays(year) {
  const apiCountries = COUNTRIES.filter(c => c.code);
  const results = await Promise.all(apiCountries.map(async c => {
    try {
      const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/${c.code}`);
      if (!res.ok) return [];
      const data = await res.json();
      return data
        .filter(h => h.global !== false) // only national holidays
        .filter(h => !h.types || h.types.includes("Public"))
        .map(h => ({ country: c.name, date: h.date, name: h.name || h.localName }));
    } catch {
      return [];
    }
  }));
  return results.flat();
}

// --- Render ---
function formatDate(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function dayOfWeek(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-US", { weekday: "long" });
}

function renderCalendar(filtered, statusMap, year, monthFilter) {
  const wrap = document.getElementById("calendar-wrap");
  wrap.innerHTML = "";

  // Decide which months to show. If a specific month is selected, just that one. Otherwise all 12.
  const months = monthFilter === "" ? [...Array(12).keys()] : [+monthFilter];
  const grid = document.createElement("div");
  grid.className = "calendar-grid";

  // Bucket holidays by date string
  const byDate = new Map();
  for (const h of filtered) {
    if (!byDate.has(h.date)) byDate.set(h.date, []);
    byDate.get(h.date).push(h);
  }

  for (const m of months) {
    const first = new Date(year, m, 1);
    const last  = new Date(year, m + 1, 0);
    const startDow = first.getDay();
    const daysInMonth = last.getDate();
    const monthName = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });

    const cal = document.createElement("div");
    cal.className = "calendar";
    cal.innerHTML = `
      <div class="calendar-title">${monthName}</div>
      <table class="calendar-table">
        <thead><tr>
          <th>Sun</th><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th><th>Sat</th>
        </tr></thead>
        <tbody></tbody>
      </table>
    `;
    const tbody = cal.querySelector("tbody");

    let day = 1;
    for (let row = 0; row < 6 && day <= daysInMonth; row++) {
      const tr = document.createElement("tr");
      for (let col = 0; col < 7; col++) {
        const td = document.createElement("td");
        const cellIndex = row * 7 + col;
        if (cellIndex < startDow || day > daysInMonth) {
          td.className = "empty";
        } else {
          const iso = `${year}-${String(m+1).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
          const items = byDate.get(iso) || [];
          if (items.length) {
            // Pick the "worst" status to color the cell
            const statuses = items.map(h => classifyStatus(statusMap[h.country] || ""));
            const worst = statuses.includes("none") ? "none" : statuses.includes("limited") ? "limited" : "normal";
            td.className = `holiday status-${worst}`;
            const tipLines = items.slice(0, 8).map(h => `${flagText(COUNTRY_BY_NAME[h.country]?.iso)} ${h.country}: ${h.name}`);
            if (items.length > 8) tipLines.push(`+${items.length - 8} more`);
            td.title = tipLines.join("\n");
            td.innerHTML = `${day}${items.length > 1 ? `<span class="holiday-count">${items.length} countries</span>` : ""}`;
          } else {
            td.textContent = day;
          }
          day++;
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    grid.appendChild(cal);
  }
  wrap.appendChild(grid);
}

function render(allHolidays, statusMap, filters) {
  const root = document.getElementById("results");
  root.innerHTML = "";

  const filtered = allHolidays.filter(h => {
    if (filters.country && h.country !== filters.country) return false;
    if (filters.month !== "" && new Date(h.date+"T00:00:00").getMonth() !== +filters.month) return false;
    return true;
  });

  filtered.sort((a,b) => a.date.localeCompare(b.date) || a.country.localeCompare(b.country));

  renderCalendar(filtered, statusMap, +filters.year, filters.month);

  if (!filtered.length) {
    root.innerHTML = `<p class="status-msg">No holidays match your filters.</p>`;
    return;
  }

  // Group by month
  const byMonth = new Map();
  for (const h of filtered) {
    const month = h.date.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(h);
  }

  for (const [month, items] of byMonth) {
    const section = document.createElement("section");
    section.className = "month-section";
    const monthLabel = new Date(month + "-01T00:00:00").toLocaleDateString("en-US", { month: "long", year: "numeric" });
    section.innerHTML = `<h2 class="month-header">${monthLabel}</h2>`;
    const list = document.createElement("div");
    list.className = "holiday-list";

    for (const h of items) {
      const statusText = statusMap[h.country] || "Normal processing";
      const statusKind = classifyStatus(statusText);
      const card = document.createElement("div");
      card.className = "holiday-card";
      card.innerHTML = `
        <div class="holiday-date">
          ${formatDate(h.date)}
          <span class="day-of-week">${dayOfWeek(h.date)}</span>
        </div>
        <div class="holiday-country">${flagImg(COUNTRY_BY_NAME[h.country]?.iso, 18)} <span>${escapeHtml(h.country)}</span></div>
        <div class="holiday-name">${escapeHtml(h.name)}</div>
        <div class="holiday-status">
          <span class="badge badge-${statusKind}">${labelFor(statusKind)}</span>
          <div style="margin-top:4px; color: var(--muted);">${escapeHtml(statusText)}</div>
        </div>
      `;
      list.appendChild(card);
    }
    section.appendChild(list);
    root.appendChild(section);
  }
}

function labelFor(kind) {
  return kind === "normal" ? "Normal" : kind === "limited" ? "Limited" : "No processing";
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

// --- Init ---
async function init() {
  const msg = document.getElementById("status-msg");
  const yearSelect = document.getElementById("year");
  const countrySelect = document.getElementById("country");

  const thisYear = new Date().getFullYear();
  for (const y of [thisYear - 1, thisYear, thisYear + 1]) {
    const opt = document.createElement("option");
    opt.value = y; opt.textContent = y;
    if (y === thisYear) opt.selected = true;
    yearSelect.appendChild(opt);
  }
  for (const c of COUNTRIES) {
    const opt = document.createElement("option");
    opt.value = c.name;
    opt.textContent = `${flagText(c.iso)}  ${c.name}`;
    countrySelect.appendChild(opt);
  }

  let statusMap = {};
  let allHolidays = [];

  async function reload() {
    msg.textContent = "Loading holidays...";
    msg.classList.remove("error");
    const year = +yearSelect.value;
    try {
      const [status, nager, sheet] = await Promise.all([
        loadSentbeStatus(),
        loadNagerHolidays(year),
        loadSheetHolidays(COUNTRIES.filter(c => !c.code), year),
      ]);
      statusMap = status;
      allHolidays = [...nager, ...sheet];
      msg.textContent = `${allHolidays.length} holidays loaded for ${year}.`;
      apply();
    } catch (e) {
      console.error(e);
      msg.textContent = "Failed to load data. " + e.message;
      msg.classList.add("error");
    }
  }

  function apply() {
    render(allHolidays, statusMap, {
      year: yearSelect.value,
      country: countrySelect.value,
      month: document.getElementById("month").value,
    });
  }

  yearSelect.addEventListener("change", reload);
  for (const id of ["country", "month"]) {
    document.getElementById(id).addEventListener("change", apply);
  }

  await reload();
}

async function bootstrap() {
  // Check if previously authed in this session
  if (sessionStorage.getItem("sentbe-auth") === "ok") {
    document.body.classList.add("authed");
    init();
    return;
  }

  const form = document.getElementById("gate-form");
  const input = document.getElementById("gate-input");
  const error = document.getElementById("gate-error");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.textContent = "";
    const hash = await sha256Hex(input.value.trim());
    if (hash === PASSWORD_HASH) {
      sessionStorage.setItem("sentbe-auth", "ok");
      document.body.classList.add("authed");
      init();
    } else {
      error.textContent = "Incorrect password.";
      input.select();
    }
  });
}

bootstrap();
