// Renders the profile cards in assets/ from public GitHub data. No dependencies.
// Usage: GITHUB_TOKEN=... node scripts/generate.mjs
import { mkdir, writeFile } from "node:fs/promises";

const USER = "siripat01";
const TOKEN = process.env.GITHUB_TOKEN;
if (!TOKEN) throw new Error("GITHUB_TOKEN is required");

const WEEKS = 26;
const DAY = 86_400_000;
const now = new Date();

async function graphql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `bearer ${TOKEN}`, "user-agent": USER },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) {
    throw new Error(`GraphQL ${res.status}: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data;
}

// ---------- data ----------

async function profileData() {
  const months = Array.from({ length: 12 }, (_, i) => {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1));
    const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const to = new Date(Math.min(next.getTime() - 1000, now.getTime()));
    return { from, to, label: from.toLocaleString("en-US", { month: "short", timeZone: "UTC" }) };
  });
  const monthFields = months
    .map(
      (m, i) =>
        `m${i}: contributionsCollection(from: "${m.from.toISOString()}", to: "${m.to.toISOString()}") { totalCommitContributions totalPullRequestContributions }`,
    )
    .join("\n");

  const data = await graphql(`{
    user(login: "${USER}") {
      id
      contributionsCollection {
        contributionCalendar { totalContributions weeks { contributionDays { contributionCount date } } }
      }
      ${monthFields}
      repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
        nodes { languages(first: 10) { edges { size node { name color } } } }
      }
    }
    opened: search(type: ISSUE, query: "author:${USER} is:pr is:public") { issueCount }
    merged: search(type: ISSUE, query: "author:${USER} is:pr is:merged is:public") { issueCount }
  }`);

  const calendar = data.user.contributionsCollection.contributionCalendar;
  const languages = new Map();
  for (const repo of data.user.repositories.nodes) {
    for (const { size, node } of repo.languages.edges) {
      const entry = languages.get(node.name) ?? { name: node.name, color: node.color, size: 0 };
      entry.size += size;
      languages.set(node.name, entry);
    }
  }

  return {
    id: data.user.id,
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) => w.contributionDays),
    weeks: calendar.weeks.map((w) => w.contributionDays.reduce((n, d) => n + d.contributionCount, 0)),
    months: months.map((m, i) => ({
      label: m.label,
      commits: data.user[`m${i}`].totalCommitContributions,
      prs: data.user[`m${i}`].totalPullRequestContributions,
    })),
    prsOpened: data.opened.issueCount,
    prsMerged: data.merged.issueCount,
    languages: [...languages.values()].sort((a, b) => b.size - a.size),
  };
}

async function repoData(name, authorId) {
  const since = new Date(now.getTime() - WEEKS * 7 * DAY);
  const weekly = Array(WEEKS).fill(0);
  let cursor = null;
  let info;
  do {
    const data = await graphql(
      `query ($name: String!, $author: ID!, $since: GitTimestamp!, $cursor: String) {
        repository(owner: "${USER}", name: $name) {
          pushedAt
          defaultBranchRef { target { ... on Commit {
            all: history(author: { id: $author }) { totalCount }
            recent: history(author: { id: $author }, since: $since, first: 100, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes { committedDate }
            }
          } } }
        }
        merged: search(type: ISSUE, query: "repo:${USER}/${name} author:${USER} is:pr is:merged") { issueCount }
      }`,
      { name, author: authorId, since: since.toISOString(), cursor },
    );
    const target = data.repository.defaultBranchRef.target;
    for (const { committedDate } of target.recent.nodes) {
      const index = Math.floor((new Date(committedDate) - since) / (7 * DAY));
      weekly[Math.max(0, Math.min(WEEKS - 1, index))] += 1;
    }
    cursor = target.recent.pageInfo.hasNextPage ? target.recent.pageInfo.endCursor : null;
    info = {
      commits: target.all.totalCount,
      merged: data.merged.issueCount,
      pushedAt: new Date(data.repository.pushedAt),
      weekly,
    };
  } while (cursor);
  return info;
}

// ---------- drawing helpers ----------

const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans','Noto Sans Thai',Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (n) => n.toLocaleString("en-US");
const round = (n) => Math.round(n * 10) / 10;
const date = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" });

function text(x, y, content, { size = 14, fill = "#c9d1d9", weight = 400, anchor = "start", mono = false, extra = "" } = {}) {
  return `<text x="${x}" y="${y}" font-family="${mono ? MONO : SANS}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" ${extra}>${esc(content)}</text>`;
}

const rect = (x, y, w, h, r, fill, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;

// Looping reveal: hidden until `from`% of the cycle, then stays until the cycle restarts.
function reveal(name, from, duration, { to = 94, dy = 8 } = {}) {
  return {
    css: `.${name}{animation:${name} ${duration}s ease-out infinite}
@keyframes ${name}{0%,${from}%{opacity:0;transform:translateY(${dy}px)}${from + 4}%,${to}%{opacity:1;transform:translateY(0)}${Math.min(to + 4, 100)}%,100%{opacity:0;transform:translateY(0)}}`,
    cls: name,
  };
}

function svg({ width, height, title, accent, accent2, body, css = "", defs = "" }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d1117"/><stop offset="1" stop-color="#111827"/></linearGradient>
<linearGradient id="accent" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${accent}"/><stop offset="1" stop-color="${accent2}"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="${accent}" stop-opacity=".35"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
<radialGradient id="glow2"><stop offset="0" stop-color="${accent2}" stop-opacity=".25"/><stop offset="1" stop-color="${accent2}" stop-opacity="0"/></radialGradient>
<clipPath id="card"><rect width="${width}" height="${height}" rx="18"/></clipPath>
${defs}
</defs>
<style>
.blob{animation:drift 14s ease-in-out infinite alternate}
.blob2{animation:drift 18s ease-in-out infinite alternate-reverse}
@keyframes drift{from{transform:translate(0,0)}to{transform:translate(70px,28px)}}
${css}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
<g clip-path="url(#card)">
<rect width="${width}" height="${height}" fill="url(#bg)"/>
<circle class="blob" cx="${width * 0.12}" cy="0" r="220" fill="url(#glow)"/>
<circle class="blob2" cx="${width * 0.82}" cy="${height}" r="240" fill="url(#glow2)"/>
${body}
</g>
<rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="18" fill="none" stroke="#30363d"/>
</svg>
`;
}

function sparkline(values, x, y, width, height) {
  const max = Math.max(...values, 1);
  const bar = width / values.length;
  return values
    .map((v, i) => {
      const h = v ? Math.max(3, (v / max) * height) : 2;
      return rect(round(x + i * bar), round(y + height - h), round(bar - 2.5), round(h), 1.5, v ? "url(#accent)" : "#21262d",
        `class="bar" style="animation-delay:${round(i * 0.04)}s"`);
    })
    .join("");
}

// ---------- hero ----------

function hero() {
  const roles = ["AI infrastructure", "MLOps pipelines", "platform engineering", "backend systems", "AI agents"];
  const cycle = roles.length * 3;
  const css = [];
  const defs = [];
  const typed = roles
    .map((role, i) => {
      const width = role.length * 13.2;
      const start = (i / roles.length) * 100;
      const span = 100 / roles.length;
      const at = (f) => round(start + span * f);
      css.push(`@keyframes type${i}{0%,${at(0)}%{width:0}${at(0.4)}%,${at(0.82)}%{width:${round(width)}px}${at(0.97)}%,100%{width:0}}
@keyframes caret${i}{0%,${at(0)}%{transform:translateX(0);opacity:${i ? 0 : 1}}${at(0.001) + 0.01}%{opacity:1}${at(0.4)}%,${at(0.82)}%{transform:translateX(${round(width)}px);opacity:1}${at(0.97)}%{transform:translateX(0);opacity:1}${at(0.99)}%,100%{opacity:0}}`);
      defs.push(`<clipPath id="role${i}"><rect x="196" y="140" height="40" width="${i ? 0 : round(width)}" style="animation:type${i} ${cycle}s steps(${role.length},end) infinite"/></clipPath>`);
      return `<g clip-path="url(#role${i})">${text(196, 167, role, { size: 22, mono: true, fill: "#79c0ff", weight: 600, extra: `textLength="${round(width)}" lengthAdjust="spacingAndGlyphs"` })}</g>
<rect x="198" y="148" width="11" height="23" fill="#79c0ff" opacity="${i ? 0 : 1}" style="animation:caret${i} ${cycle}s linear infinite"/>`;
    })
    .join("");

  const layers = [[60, 115, 170], [40, 90, 140, 190], [65, 115, 165], [115]];
  const layerX = [650, 715, 780, 845];
  let edges = "";
  let nodes = "";
  layers.forEach((ys, l) => {
    ys.forEach((y, n) => {
      (layers[l + 1] ?? []).forEach((y2, m) => {
        const path = `M${layerX[l]} ${y}L${layerX[l + 1]} ${y2}`;
        edges += `<path d="${path}" stroke="#30363d" stroke-width="1"/>`;
        if ((n + m + l) % 3 === 0) {
          edges += `<path class="signal" d="${path}" stroke="url(#accent)" stroke-width="2" stroke-linecap="round" fill="none" style="animation-delay:${round(l * 0.6 + n * 0.17)}s"/>`;
        }
      });
      nodes += `<circle cx="${layerX[l]}" cy="${y}" r="7" fill="#0d1117" stroke="url(#accent)" stroke-width="2"/>
<circle class="neuron" cx="${layerX[l]}" cy="${y}" r="3.5" fill="#a5d6ff" style="animation-delay:${round(l * 0.6 + n * 0.12)}s"/>`;
    });
  });
  // Gradient strokes on perfectly horizontal paths need user-space units to paint.
  defs.push(`<linearGradient id="wire" gradientUnits="userSpaceOnUse" x1="650" y1="0" x2="845" y2="0"><stop offset="0" stop-color="#58a6ff"/><stop offset="1" stop-color="#bc8cff"/></linearGradient>`);

  const body = `
${edges.replaceAll('stroke="url(#accent)" stroke-width="2" stroke-linecap', 'stroke="url(#wire)" stroke-width="2" stroke-linecap')}${nodes}
<circle cx="108" cy="115" r="62" fill="none" stroke="#30363d" stroke-width="2"/>
<circle class="orbit" cx="108" cy="115" r="62" fill="none" stroke="url(#accent)" stroke-width="3" stroke-linecap="round" stroke-dasharray="110 280"/>
${text(108, 130, "Mek", { size: 40, weight: 800, anchor: "middle", fill: "#f0f6fc" })}
${text(196, 74, `@${USER}`, { size: 14, mono: true, fill: "#8b949e" })}
${text(196, 116, "Hi, I'm Siripat", { size: 42, weight: 800, fill: "#f0f6fc" })}
<circle class="neuron" cx="${196 + 4}" cy="197" r="4" fill="#3fb950"/>
${text(212, 202, "Computer Engineering · KOSEN-KMITL, Thailand", { size: 14, fill: "#8b949e" })}
${typed}`;

  css.push(`.orbit{transform-origin:108px 115px;animation:spin 7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.signal{stroke-dasharray:14 200;stroke-dashoffset:14;animation:signal 2.4s linear infinite}
@keyframes signal{to{stroke-dashoffset:-90}}
.neuron{animation:pulse 2.4s ease-in-out infinite}
@keyframes pulse{0%,100%{opacity:.35}50%{opacity:1}}`);

  return svg({
    width: 900, height: 230, accent: "#58a6ff", accent2: "#bc8cff",
    title: "Siripat (Mek), Computer Engineering student working on AI infrastructure, MLOps, platform engineering and backend systems",
    body, css: css.join("\n"), defs: defs.join("\n"),
  });
}

// ---------- repo cards ----------

function roomflowScene() {
  const cycle = 10;
  const css = [];
  const block = (name, at, col, row, span, color, label) => {
    const r = reveal(name, at, cycle);
    css.push(r.css);
    const x = 582 + col * 70;
    const y = 76 + row * 38;
    return `<g class="${r.cls}">${rect(x + 2, y + 3, span * 70 - 4, 32, 7, color, 'fill-opacity=".22"')}
${rect(x + 2, y + 3, 4, 32, 2, color)}${text(x + 13, y + 24, label, { size: 12, weight: 600, fill: "#f0f6fc" })}</g>`;
  };
  let grid = "";
  ["09:00", "10:00", "11:00", "13:00"].forEach((t, i) => {
    grid += text(617 + i * 70, 66, t, { size: 11, anchor: "middle", mono: true, fill: "#6e7681" });
  });
  ["Lab A", "Lab B", "Meet 1", "Studio"].forEach((room, i) => {
    grid += text(570, 100 + i * 38, room, { size: 12, anchor: "end", fill: "#8b949e" });
    for (let c = 0; c < 4; c++) grid += rect(582 + c * 70 + 2, 79 + i * 38, 66, 32, 7, "#161b22", 'stroke="#21262d"');
  });
  const blocks =
    block("b1", 6, 0, 0, 2, "#58a6ff", "Robotics") +
    block("b2", 14, 2, 1, 2, "#bc8cff", "AI club") +
    block("b3", 22, 0, 2, 1, "#f778ba", "Review") +
    block("b4", 30, 1, 3, 2, "#3fb950", "Project");

  css.push(`.clash{opacity:0;animation:clash ${cycle}s ease-in-out infinite}
@keyframes clash{0%,40%{opacity:0;transform:translateX(0)}43%{opacity:1;transform:translateX(0)}46%{opacity:1;transform:translateX(-6px)}49%{opacity:1;transform:translateX(6px)}52%{opacity:1;transform:translateX(-4px)}55%,60%{opacity:1;transform:translateX(0)}66%,100%{opacity:0}}
.scan{opacity:0;animation:scan ${cycle}s linear infinite}
@keyframes scan{0%,66%{opacity:0;transform:translateY(0)}68%{opacity:1;transform:translateY(0)}73%{transform:translateY(40px)}78%{opacity:1;transform:translateY(0)}80%,100%{opacity:0}}`);
  const done = reveal("checkin", 79, cycle);
  css.push(done.css);

  const clash = `<g class="clash">${rect(654, 79, 66, 32, 7, "#f85149", 'fill-opacity=".3" stroke="#f85149"')}
${text(687, 100, "overlap ✕", { size: 11, anchor: "middle", weight: 700, fill: "#ffa198" })}</g>`;

  let qr = "";
  const cells = ["1110111", "1010101", "1110111", "0001000", "1101011", "1010010", "1110101"];
  cells.forEach((row, y) => [...row].forEach((on, x) => {
    if (on === "1") qr += rect(582 + x * 6, 236 + y * 6, 6, 6, 0, "#c9d1d9");
  }));
  const checkin = `${qr}<rect class="scan" x="578" y="234" width="50" height="2.5" fill="#3fb950"/>
${text(644, 254, "QR check-in", { size: 13, weight: 600, fill: "#f0f6fc" })}
<g class="${done.cls}">${text(644, 273, "✓ Lab A checked in", { size: 12, fill: "#3fb950" })}</g>`;

  return { body: grid + blocks + clash + checkin, css: css.join("\n") };
}

function hiwkawScene() {
  const cycle = 11;
  const css = [];
  const show = (name, from, inner, options) => {
    const r = reveal(name, from, cycle, options);
    css.push(r.css);
    return `<g class="${r.cls}">${inner}</g>`;
  };
  const chat =
    show("c1", 4, `${rect(668, 44, 198, 34, 17, "url(#accent)")}${text(767, 66, "ขอกะเพราไก่ไข่ดาว 1 ที่", { size: 13, anchor: "middle", fill: "#ffffff", weight: 600 })}`) +
    `<g class="dots">${rect(540, 90, 62, 28, 14, "#21262d")}${[0, 1, 2].map((i) => `<circle class="dot" cx="${558 + i * 13}" cy="104" r="3.5" fill="#8b949e" style="animation-delay:${i * 0.15}s"/>`).join("")}</g>` +
    show("c2", 24, `${rect(540, 90, 226, 52, 17, "#21262d")}${text(556, 112, "ได้เลย! ยอดรวม ฿60", { size: 13, fill: "#f0f6fc" })}${text(556, 131, "ยืนยันออเดอร์ไหมครับ", { size: 13, fill: "#f0f6fc" })}`) +
    show("c3", 38, `${rect(782, 154, 84, 32, 16, "url(#accent)")}${text(824, 175, "ยืนยัน", { size: 13, anchor: "middle", fill: "#ffffff", weight: 600 })}`);

  const steps = ["confirmed", "preparing", "ready"];
  let tracker = rect(566, 236, 270, 4, 2, "#21262d") + `<rect class="progress" x="566" y="236" width="270" height="4" rx="2" fill="#3fb950"/>`;
  steps.forEach((step, i) => {
    const x = 566 + i * 135;
    tracker += `<circle cx="${x}" cy="238" r="9" fill="#0d1117" stroke="#30363d" stroke-width="2"/>`;
    tracker += show(`s${i}`, 48 + i * 15, `<circle cx="${x}" cy="238" r="9" fill="#3fb950"/>${text(x, 242, "✓", { size: 11, anchor: "middle", fill: "#0d1117", weight: 800 })}`, { dy: 0 });
    tracker += text(x, 266, step, { size: 11, anchor: "middle", mono: true, fill: "#8b949e" });
  });

  // A bowl with rising steam, sitting beside the chat.
  const bowl = `<g>${[0, 1, 2].map((i) => `<path class="steam" d="M${805 + i * 17} 120c-7-9 7-13 0-23" stroke="#c9d1d9" stroke-width="2.5" stroke-linecap="round" fill="none" style="animation-delay:${i * 0.45}s"/>`).join("")}
<path d="M790 126h64c-2 16-14 25-32 25s-30-9-32-25z" fill="url(#accent)"/>${rect(786, 122, 72, 5, 2.5, "#f0f6fc")}</g>`;

  css.push(`.dots{opacity:0;animation:dots ${cycle}s linear infinite}
@keyframes dots{0%,10%{opacity:0}12%,22%{opacity:1}24%,100%{opacity:0}}
.dot{animation:hop .9s ease-in-out infinite}
@keyframes hop{0%,60%,100%{transform:translateY(0)}30%{transform:translateY(-5px)}}
.steam{animation:steam 2.2s ease-in-out infinite}
@keyframes steam{0%{opacity:0;transform:translateY(8px)}50%{opacity:.8}100%{opacity:0;transform:translateY(-8px)}}
.progress{transform-origin:566px 238px;animation:progress ${cycle}s ease-in-out infinite}
@keyframes progress{0%,48%{transform:scaleX(0)}63%{transform:scaleX(.5)}78%,94%{transform:scaleX(1)}98%,100%{transform:scaleX(0)}}`);

  return { body: chat + bowl + tracker, css: css.join("\n") };
}

function mlopsScene() {
  const cycle = 8;
  const css = [];
  let body = "";
  const stages = [
    { x: 520, label: "ZenML", sub: "train", color: "#bc8cff" },
    { x: 646, label: "S3 / MinIO", sub: "store", color: "#d29922" },
    { x: 772, label: "FastAPI", sub: "serve", color: "#3fb950" },
  ];
  stages.forEach((s, i) => {
    if (i < 2) {
      const x1 = s.x + 100;
      body += `<path d="M${x1} 76h26" stroke="#30363d" stroke-width="3"/>`;
      body += `<circle class="packet" cx="${x1}" cy="76" r="4.5" fill="${stages[i + 1].color}" style="animation-delay:${i * 0.8}s"/>`;
    }
    body += rect(s.x, 48, 100, 56, 12, "#161b22", 'stroke="#30363d"');
    body += rect(s.x, 48, 100, 56, 12, "none", `class="stage" stroke="${s.color}" stroke-width="2" style="animation-delay:${i * 0.8}s"`);
    body += text(s.x + 50, 73, s.label, { size: 13, weight: 700, anchor: "middle", fill: "#f0f6fc" });
    body += text(s.x + 50, 92, s.sub, { size: 11, anchor: "middle", mono: true, fill: s.color });
  });

  body += rect(520, 122, 352, 152, 12, "#161b22", 'stroke="#30363d"');
  body += text(536, 144, "time series forecast", { size: 11, mono: true, fill: "#8b949e" });
  body += rect(798, 134, 10, 3, 1.5, "#58a6ff") + text(812, 139, "actual", { size: 10, fill: "#8b949e" });
  body += rect(798, 147, 10, 3, 1.5, "#3fb950") + text(812, 152, "predicted", { size: 10, fill: "#8b949e" });
  for (let i = 0; i < 3; i++) body += `<path d="M536 ${178 + i * 34}H856" stroke="#21262d"/>`;

  const history = [238, 222, 232, 206, 220, 196, 214, 188, 204, 182, 196];
  const forecast = [196, 172, 190, 164, 180, 154];
  const step = 20;
  const line = (values, start) => values.map((v, i) => `${i ? "L" : "M"}${start + i * step} ${v}`).join("");
  const forecastStart = 536 + (history.length - 1) * step;
  const upper = forecast.map((v, i) => `${forecastStart + i * step} ${v - i * 4}`);
  const lower = forecast.map((v, i) => `${forecastStart + i * step} ${v + i * 4}`).reverse();

  body += `<path d="M${forecastStart} 160V264" stroke="#484f58" stroke-dasharray="3 4"/>`;
  body += `<path class="band" d="M${[...upper, ...lower].join("L")}Z" fill="#3fb950" fill-opacity=".16"/>`;
  body += `<path class="history" d="${line(history, 536)}" fill="none" stroke="#58a6ff" stroke-width="2.5" stroke-linejoin="round" pathLength="100"/>`;
  body += `<g class="forecast"><path d="${line(forecast, forecastStart)}" fill="none" stroke="#3fb950" stroke-width="2.5" stroke-dasharray="6 5" stroke-linejoin="round"/></g>`;

  css.push(`.packet{animation:packet 1.6s ease-in-out infinite}
@keyframes packet{0%{transform:translateX(0);opacity:0}15%,85%{opacity:1}100%{transform:translateX(26px);opacity:0}}
.stage{animation:stage 2.4s ease-in-out infinite}
@keyframes stage{0%,100%{opacity:.15}30%{opacity:1}65%{opacity:.15}}
.history{stroke-dasharray:100;animation:history ${cycle}s ease-in-out infinite}
@keyframes history{0%{stroke-dashoffset:100;opacity:1}40%,92%{stroke-dashoffset:0;opacity:1}97%,100%{stroke-dashoffset:0;opacity:0}}
.forecast{animation:forecast ${cycle}s ease-out infinite}
@keyframes forecast{0%,40%{clip-path:inset(-10px 100% -10px 0)}65%,92%{clip-path:inset(-10px -10px -10px 0);opacity:1}97%,100%{opacity:0}}
.band{animation:band ${cycle}s ease-out infinite}
@keyframes band{0%,55%{opacity:0}70%,92%{opacity:1}97%,100%{opacity:0}}`);

  return { body, css: css.join("\n") };
}

function promptScene() {
  const cycle = 10;
  const css = [];
  const defs = [];
  let body = rect(520, 40, 352, 130, 12, "#010409", 'stroke="#30363d"');
  ["#f85149", "#d29922", "#3fb950"].forEach((c, i) => (body += `<circle cx="${540 + i * 16}" cy="57" r="4.5" fill="${c}"/>`));

  const command = (name, y, content, from, to) => {
    const width = content.length * 7.2;
    css.push(`@keyframes ${name}{0%,${from}%{width:0}${to}%,94%{width:${width + 4}px}98%,100%{width:0}}`);
    defs.push(`<clipPath id="${name}"><rect x="536" y="${y - 14}" height="20" width="${width + 4}" style="animation:${name} ${cycle}s steps(${content.length},end) infinite"/></clipPath>`);
    return `<g clip-path="url(#${name})">${text(538, y, content, { size: 12, mono: true, fill: "#f0f6fc", extra: `textLength="${width}" lengthAdjust="spacingAndGlyphs"` })}</g>`;
  };
  const output = (name, y, content, from, fill) => {
    const r = reveal(name, from, cycle, { dy: 4 });
    css.push(r.css);
    return `<g class="${r.cls}">${text(538, y, content, { size: 12, mono: true, fill })}</g>`;
  };
  body += command("cmd1", 86, '$ prompt-vcs add "Code Review"', 4, 24);
  body += output("out1", 106, "✓ prompt added", 27, "#3fb950");
  body += command("cmd2", 132, "$ prompt-vcs list", 40, 52);
  body += output("out2", 152, "• Code Review", 56, "#79c0ff");

  const main = "M548 238H844";
  const branch = "M628 238C652 238 652 204 684 204H732C764 204 764 238 788 238";
  body += `<path d="${main}" stroke="#30363d" stroke-width="3"/><path d="${branch}" stroke="#30363d" stroke-width="3" fill="none"/>`;
  body += `<path class="trunk" d="${main}" stroke="#00add8" stroke-width="3" pathLength="100"/>`;
  body += `<path class="side" d="${branch}" stroke="#bc8cff" stroke-width="3" fill="none" pathLength="100"/>`;
  const commits = [
    { x: 548, y: 238, label: "v1", at: 8, color: "#00add8" },
    { x: 628, y: 238, label: "v2", at: 24, color: "#00add8" },
    { x: 684, y: 204, label: "tone", at: 40, color: "#bc8cff" },
    { x: 732, y: 204, label: "fix", at: 52, color: "#bc8cff" },
    { x: 788, y: 238, label: "v3", at: 66, color: "#00add8" },
    { x: 844, y: 238, label: "v4", at: 76, color: "#00add8" },
  ];
  commits.forEach((c, i) => {
    const r = reveal(`k${i}`, c.at, cycle, { dy: 0 });
    css.push(r.css);
    body += `<g class="${r.cls}"><circle cx="${c.x}" cy="${c.y}" r="8" fill="#0d1117" stroke="${c.color}" stroke-width="3"/>
${text(c.x, c.y === 204 ? 188 : 264, c.label, { size: 11, mono: true, anchor: "middle", fill: "#8b949e" })}</g>`;
  });

  css.push(`.trunk{stroke-dasharray:100;animation:trunk ${cycle}s linear infinite}
@keyframes trunk{0%,8%{stroke-dashoffset:100}76%,94%{stroke-dashoffset:0;opacity:1}98%,100%{opacity:0}}
.side{stroke-dasharray:100;animation:side ${cycle}s linear infinite}
@keyframes side{0%,26%{stroke-dashoffset:100}66%,94%{stroke-dashoffset:0;opacity:1}98%,100%{opacity:0}}`);

  return { body, css: css.join("\n"), defs: defs.join("\n") };
}

function nebulaScene() {
  const cycle = 10;
  const css = [];
  const show = (name, from, to, inner) => {
    const r = reveal(name, from, cycle, { to, dy: 4 });
    css.push(r.css);
    return `<g class="${r.cls}">${inner}</g>`;
  };

  let body = `<path d="M695 74C695 100 602 96 602 122M695 74C695 100 788 96 788 122" stroke="#30363d" stroke-width="2" fill="none"/>`;
  body += rect(615, 32, 160, 42, 12, "#161b22", 'stroke="url(#accent)" stroke-width="1.5"');
  body += text(695, 58, "Nebula API", { size: 14, weight: 700, anchor: "middle", fill: "#f0f6fc" });

  [
    { x: 520, name: "AWS EKS", price: "$$", color: "#f0883e" },
    { x: 706, name: "GCP GKE", price: "$ cheapest", color: "#3fb950" },
  ].forEach((cluster, i) => {
    body += rect(cluster.x, 122, 164, 104, 12, "#161b22", 'stroke="#30363d"');
    body += text(cluster.x + 12, 145, cluster.name, { size: 12, weight: 700, fill: "#f0f6fc" });
    body += show(`price${i}`, 14, 88, text(cluster.x + 154, 145, cluster.price, { size: 10, anchor: "end", mono: true, fill: cluster.color }));
    for (let g = 0; g < 4; g++) {
      const gx = cluster.x + 14 + g * 35;
      body += rect(gx, 160, 30, 46, 6, "#0d1117", 'stroke="#30363d"');
      body += text(gx + 15, 219, "GPU", { size: 8.5, anchor: "middle", mono: true, fill: "#6e7681" });
      if (i === 1) body += show(`gpu${g}`, 46 + g * 6, 82, rect(gx + 3, 163, 24, 40, 4, "url(#accent)"));
    }
  });

  body += show("chosen", 40, 82, rect(706, 122, 164, 104, 12, "none", 'stroke="#3fb950" stroke-width="2"'));
  body += `<circle class="job" r="6" fill="#d2a8ff"/>`;
  body +=
    show("step1", 8, 24, text(695, 254, "1 · dry run compares price", { size: 12.5, anchor: "middle", mono: true, fill: "#d2a8ff" })) +
    show("step2", 32, 70, text(695, 254, "2 · place on the cheapest cluster", { size: 12.5, anchor: "middle", mono: true, fill: "#3fb950" })) +
    show("step3", 78, 92, text(695, 254, "3 · idle GPUs scale to zero", { size: 12.5, anchor: "middle", mono: true, fill: "#79c0ff" }));
  body += text(695, 281, "illustration of the target design", { size: 10.5, anchor: "middle", fill: "#6e7681" });

  css.push(`.job{offset-path:path("M695 74C695 100 788 96 788 122");animation:job ${cycle}s ease-in-out infinite}
@keyframes job{0%,30%{offset-distance:0%;opacity:0}33%{opacity:1}44%{offset-distance:100%;opacity:1}47%,100%{offset-distance:100%;opacity:0}}`);

  return { body, css: css.join("\n") };
}

const PROJECTS = [
  {
    file: "repo-nebula", name: "Nebula", scene: nebulaScene, badge: "IN DEVELOPMENT",
    accent: "#a371f7", accent2: "#58a6ff",
    lines: ["Multi-cloud GPU platform for training, serving", "and observing AI workloads. Built so far: web", "console and a Go API on a local cluster."],
    tags: ["Go", "Kubernetes", "TanStack", "OpenAPI"],
    // Private repository: the workflow token cannot read it, so these are a fixed snapshot.
    snapshot: {
      commits: 129, merged: 5, weekly: [1, 56, 34, 5, 2, 2, 1, 1, 9, 9, 1, 8],
      sparkLabel: "commits per day, 13–24 Dec", footer: "Private repo · numbers as of 30 Dec 2026",
    },
  },
  {
    file: "repo-roomflow", repo: "room_booking", name: "RoomFlow", scene: roomflowScene,
    accent: "#58a6ff", accent2: "#bc8cff",
    lines: ["Room and resource booking for schools and", "organizations, with approvals, waitlists and", "QR check-in."],
    tags: ["TypeScript", "Prisma", "PostgreSQL"],
  },
  {
    file: "repo-hiwkaw", repo: "Food-ordering-project-school", name: "หิวข้าว (Hiw Kaw)", scene: hiwkawScene,
    accent: "#f0883e", accent2: "#f778ba",
    lines: ["Food ordering through a Next.js web app", "and a LINE chat assistant."],
    tags: ["FastAPI", "MongoDB", "LangChain", "Next.js"],
  },
  {
    file: "repo-mlops", repo: "MLOps", name: "AutoGluon MLOps", scene: mlopsScene,
    accent: "#3fb950", accent2: "#39c5cf",
    lines: ["Trains time series models with ZenML, stores", "them in S3 or MinIO, and serves them through", "FastAPI."],
    tags: ["AutoGluon", "ZenML", "MLflow", "Docker"],
  },
  {
    file: "repo-prompt-vcs", repo: "prompt_vcs", name: "Prompt Version Control", scene: promptScene,
    accent: "#00add8", accent2: "#bc8cff",
    lines: ["Manage LLM prompts with a Go command-line", "tool and API and a React web interface."],
    tags: ["Go", "React", "TypeScript"],
  },
];

function repoCard(project, stats) {
  const scene = project.scene();
  let body = text(32, 52, project.name, { size: 28, weight: 800, fill: "#f0f6fc" });
  body += rect(32, 64, 56, 4, 2, "url(#accent)");
  if (project.badge) {
    body += rect(150, 31, 128, 24, 12, "#161b22", 'stroke="url(#accent)"');
    body += text(214, 47, project.badge, { size: 10.5, weight: 700, anchor: "middle", fill: "#d2a8ff" });
  }
  project.lines.forEach((l, i) => (body += text(32, 96 + i * 21, l, { size: 14.5, fill: "#adbac7" })));

  let x = 32;
  for (const tag of project.tags) {
    const width = Math.round(tag.length * 7.2 + 22);
    body += rect(x, 160, width, 24, 12, "#161b22", 'stroke="#30363d"');
    body += text(x + width / 2, 176, tag, { size: 12, anchor: "middle" });
    x += width + 8;
  }

  const figure = (fx, value, label) =>
    text(fx, 228, value, { size: 26, weight: 800, fill: "#f0f6fc" }) + text(fx, 246, label, { size: 11.5, fill: "#8b949e" });
  body += figure(32, num(stats.commits), "my commits");
  if (stats.merged) body += figure(132, num(stats.merged), "my merged PRs");
  if (stats.weekly.some(Boolean)) {
    body += sparkline(stats.weekly, 254, 200, 208, 34);
    body += text(254, 249, stats.sparkLabel ?? `commits per week, last ${WEEKS} weeks`, { size: 11.5, fill: "#8b949e" });
  }
  body += text(32, 280, stats.footer ?? `Last push ${date(stats.pushedAt)}`, { size: 11.5, mono: true, fill: "#6e7681" });
  body += `<path d="M490 24V276" stroke="#21262d"/>`;
  body += scene.body;

  return svg({
    width: 900, height: 300, accent: project.accent, accent2: project.accent2,
    title: `${project.name}: ${project.lines.join(" ")} ${stats.commits} commits${stats.merged ? `, ${stats.merged} merged pull requests` : ""}.`,
    body,
    css: `${scene.css}
.bar{transform-box:fill-box;transform-origin:bottom;animation:grow .7s ease-out backwards}
@keyframes grow{from{transform:scaleY(0)}}`,
    defs: scene.defs,
  });
}

// ---------- activity dashboard ----------

function activity(data) {
  const commits12 = data.months.reduce((n, m) => n + m.commits, 0);
  let body = text(32, 44, "Shipping activity", { size: 22, weight: 800, fill: "#f0f6fc" });
  body += text(868, 43, `updated ${date(now)}`, { size: 11.5, mono: true, anchor: "end", fill: "#6e7681" });

  const tiles = [
    { value: data.total, label: "contributions · 12 months", color: "#39d353" },
    { value: commits12, label: "public commits · 12 months", color: "#58a6ff" },
    { value: data.prsOpened, label: "public pull requests", color: "#bc8cff" },
    { value: data.prsMerged, label: "pull requests merged", color: "#f778ba" },
  ];
  tiles.forEach((tile, i) => {
    const x = 32 + i * 211;
    body += `<g class="rise" style="animation-delay:${i * 0.12}s">${rect(x, 64, 203, 86, 12, "#161b22", 'stroke="#30363d"')}
${rect(x + 16, 64, 36, 3, 1.5, tile.color)}
${text(x + 16, 110, num(tile.value), { size: 34, weight: 800, fill: tile.color })}
${text(x + 16, 133, tile.label, { size: 12, fill: "#8b949e" })}</g>`;
  });

  // Weekly contribution curve.
  const chart = { x: 32, y: 196, w: 836, h: 96 };
  const max = Math.max(...data.weeks, 1);
  const points = data.weeks.map((v, i) => [
    round(chart.x + (i / (data.weeks.length - 1)) * chart.w),
    round(chart.y + chart.h - (v / max) * chart.h),
  ]);
  const curve = points
    .map(([x, y], i) => {
      if (!i) return `M${x} ${y}`;
      const [px, py] = points[i - 1];
      const mid = round((px + x) / 2);
      return `C${mid} ${py} ${mid} ${y} ${x} ${y}`;
    })
    .join("");
  const [peakX, peakY] = points[data.weeks.indexOf(max)];
  body += text(32, 180, "Contributions per week", { size: 13, weight: 700, fill: "#f0f6fc" });
  for (let i = 0; i <= 2; i++) body += `<path d="M32 ${chart.y + (i * chart.h) / 2}H868" stroke="#21262d"/>`;
  body += `<path class="fade" d="${curve}L868 ${chart.y + chart.h}L32 ${chart.y + chart.h}Z" fill="url(#area)"/>`;
  body += `<path class="draw" d="${curve}" fill="none" stroke="#39d353" stroke-width="2.5" pathLength="100"/>`;
  body += `<circle class="ping" cx="${peakX}" cy="${peakY}" r="5" fill="none" stroke="#39d353" stroke-width="2"/>`;
  body += `<circle cx="${peakX}" cy="${peakY}" r="3.5" fill="#f0f6fc"/>`;
  body += text(peakX > 760 ? peakX - 10 : peakX + 10, peakY + 4, `peak ${max}`, { size: 11, mono: true, anchor: peakX > 760 ? "end" : "start", fill: "#f0f6fc" });

  // Commits and pull requests by month.
  const monthMax = Math.max(...data.months.flatMap((m) => [m.commits, m.prs]), 1);
  const base = 430;
  body += text(32, 326, "Public commits and pull requests by month", { size: 13, weight: 700, fill: "#f0f6fc" });
  body += rect(748, 318, 9, 9, 2, "#58a6ff") + text(762, 327, "commits", { size: 11, fill: "#8b949e" });
  body += rect(822, 318, 9, 9, 2, "#bc8cff") + text(836, 327, "PRs", { size: 11, fill: "#8b949e" });
  data.months.forEach((m, i) => {
    const x = 32 + i * 70;
    [[m.commits, "#58a6ff", 10], [m.prs, "#bc8cff", 34]].forEach(([v, color, offset]) => {
      const h = v ? Math.max(3, (v / monthMax) * 68) : 2;
      body += rect(x + offset, round(base - h), 22, round(h), 3, v ? color : "#21262d", `class="bar" style="animation-delay:${round(i * 0.07)}s"`);
      if (v) body += text(x + offset + 11, round(base - h - 5), v, { size: 10, anchor: "middle", mono: true, fill: "#8b949e" });
    });
    body += text(x + 33, 448, m.label, { size: 11, anchor: "middle", fill: "#8b949e" });
  });

  // Daily heatmap.
  const levels = ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"];
  const busiest = Math.max(...data.days.map((d) => d.contributionCount), 1);
  const offset = new Date(`${data.days[0].date}T00:00:00Z`).getUTCDay();
  body += text(32, 484, "Every day of the last year", { size: 13, weight: 700, fill: "#f0f6fc" });
  data.days.forEach((d, i) => {
    const week = Math.floor((i + offset) / 7);
    const weekday = (i + offset) % 7;
    const level = d.contributionCount ? Math.min(4, Math.ceil((d.contributionCount / busiest) * 8)) : 0;
    body += rect(32 + week * 15.8, 498 + weekday * 14, 12, 11, 2.5, levels[level],
      level ? `class="cell" style="animation-delay:${round(week * 0.07)}s"` : "");
  });

  // Languages by bytes across public repositories.
  const total = data.languages.reduce((n, l) => n + l.size, 0) || 1;
  const top = data.languages.slice(0, 5);
  const other = total - top.reduce((n, l) => n + l.size, 0);
  if (other > 0) top.push({ name: "Other", color: "#6e7681", size: other });
  body += text(32, 630, "Languages across public repos", { size: 13, weight: 700, fill: "#f0f6fc" });
  let x = 32;
  let legend = 32;
  body += `<g clip-path="url(#langs)">`;
  for (const lang of top) {
    const width = (lang.size / total) * 836;
    body += rect(round(x), 642, round(width), 12, 0, lang.color ?? "#6e7681");
    x += width;
  }
  body += `</g>`;
  for (const lang of top) {
    const label = `${lang.name} ${((lang.size / total) * 100).toFixed(1)}%`;
    body += `<circle cx="${legend + 5}" cy="675" r="5" fill="${lang.color ?? "#6e7681"}"/>` + text(legend + 16, 679, label, { size: 12 });
    legend += label.length * 6.6 + 40;
  }

  return svg({
    width: 900, height: 700, accent: "#39d353", accent2: "#58a6ff",
    title: `${data.total} contributions in the last year, ${data.prsOpened} public pull requests, ${data.prsMerged} merged.`,
    body,
    defs: `<linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#39d353" stop-opacity=".4"/><stop offset="1" stop-color="#39d353" stop-opacity="0"/></linearGradient>
<clipPath id="langs"><rect class="wipe" x="32" y="642" width="836" height="12" rx="6"/></clipPath>`,
    css: `.rise{animation:rise .7s ease-out backwards}
@keyframes rise{from{opacity:0;transform:translateY(12px)}}
.draw{stroke-dasharray:100;animation:draw 9s ease-in-out infinite}
@keyframes draw{0%{stroke-dashoffset:100}30%,100%{stroke-dashoffset:0}}
.fade{animation:fade 9s ease-in-out infinite}
@keyframes fade{0%,12%{opacity:0}35%,100%{opacity:1}}
.ping{transform-box:fill-box;transform-origin:center;animation:ping 1.8s ease-out infinite}
@keyframes ping{from{transform:scale(1);opacity:1}to{transform:scale(3);opacity:0}}
.bar{transform-box:fill-box;transform-origin:bottom;animation:grow .8s ease-out backwards}
@keyframes grow{from{transform:scaleY(0)}}
.cell{animation:wave 6s ease-in-out infinite}
@keyframes wave{0%,8%,100%{opacity:1}4%{opacity:.35}}
.wipe{transform-origin:32px 648px;animation:wipe 1.2s ease-out}
@keyframes wipe{from{transform:scaleX(0)}}`,
  });
}

// ---------- main ----------

const profile = await profileData();
const out = new URL("../assets/", import.meta.url);
await mkdir(out, { recursive: true });
await writeFile(new URL("hero.svg", out), hero());
await writeFile(new URL("activity.svg", out), activity(profile));
for (const project of PROJECTS) {
  const stats = project.snapshot ?? (await repoData(project.repo, profile.id));
  await writeFile(new URL(`${project.file}.svg`, out), repoCard(project, stats));
  console.log(project.name, stats.commits, "commits,", stats.merged, "merged PRs");
}
console.log(`${profile.total} contributions, ${profile.prsOpened} PRs, ${profile.prsMerged} merged`);
