/**
 * Close-up drawings for every room object, in the style of the detective's
 * sketchbook: sepia ink on parchment, drawn here in SVG (no third-party art).
 * Each drawing marks where its details sit, so the card can put a tappable
 * spot on the thing itself. Coordinates are in the 120 x 90 viewBox.
 */
export const ART_W = 120;
export const ART_H = 90;

export interface ClueArt {
  /** SVG markup inside the viewBox (no outer <svg>). */
  body: string;
  /** Where each detail sits: detail id -> [x, y] in viewBox units. */
  spots: Record<string, [number, number]>;
}

const INK = "#3a2a1a";
const RED = "#9b2f22";
const GREEN = "#6c8a2e";
const GOLD = "#b4842c";

const t = (x: number, y: number, s: string, size = 4.2, extra = "") =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${INK}" font-family="Georgia, serif" ${extra}>${s}</text>`;
const typed = (x: number, y: number, s: string, size = 3.8) => t(x, y, s, size, 'font-family="Courier New, monospace"');
/** Scribbled handwriting: a few wavy strokes. */
const scrawl = (x: number, y: number, w: number, n: number, gap = 4.2) =>
  Array.from({ length: n }, (_, i) => {
    const yy = y + i * gap;
    const ww = i === n - 1 ? w * 0.6 : w;
    return `<path d="M${x} ${yy} q ${ww / 6} -1.4 ${ww / 3} 0 t ${ww / 3} 0 t ${ww / 3} 0" stroke="${INK}" stroke-width="0.6" fill="none" opacity="0.7"/>`;
  }).join("");
const paper = (x: number, y: number, w: number, h: number, rot = 0, fill = "#f3e7cc") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${INK}" stroke-width="0.7" transform="rotate(${rot} ${x + w / 2} ${y + h / 2})"/>`;

const ART: Record<string, ClueArt> = {
  // ── The Wrenfield Observatory ──
  "dome.flask": {
    body: `
      <ellipse cx="60" cy="82" rx="26" ry="3" fill="${INK}" opacity="0.15"/>
      <rect x="47" y="22" width="26" height="58" rx="7" fill="#d9d4c8" stroke="${INK}" stroke-width="1.1"/>
      <path d="M52 28 v46" stroke="#fff" stroke-width="2" opacity="0.5"/>
      <rect x="50" y="12" width="20" height="11" rx="2" fill="#c7c0b2" stroke="${INK}" stroke-width="1"/>
      ${t(54.5, 19.5, "A.V.", 4.6, 'font-style="italic"')}
      <path d="M48 70 q12 4 24 0 v4 q-12 5 -24 0 z" fill="${GREEN}" opacity="0.75"/>
      <path d="M49 69 q11 3 22 0" stroke="${GREEN}" stroke-width="0.8" fill="none"/>
      <path d="M86 72 l-12 -1" stroke="${INK}" stroke-width="0.4" stroke-dasharray="1 1"/>
      ${t(87, 73, "residue", 3.6, 'font-style="italic"')}`,
    spots: { residue: [60, 72], lid: [60, 17] },
  },
  "dome.log": {
    body: `
      <path d="M12 18 q24 -6 48 0 v62 q-24 -6 -48 0 z" fill="#f3e7cc" stroke="${INK}" stroke-width="0.9"/>
      <path d="M60 18 q24 -6 48 0 v62 q-24 -6 -48 0 z" fill="#f1e4c6" stroke="${INK}" stroke-width="0.9"/>
      <path d="M60 18 v62" stroke="${INK}" stroke-width="1"/>
      ${t(17, 26, "22:40 Jupiter, seeing fair", 3.2)}${scrawl(17, 32, 38, 6)}
      ${t(65, 26, "23:05", 3.8, 'font-weight="bold"')}
      ${t(65, 33, "Tea bitter tonight.", 3.4)}${t(65, 39, "Heart racing — must", 3.4)}${t(65, 45, "be the cold.", 3.4)}
      <path d="M66 49 q8 3 18 -1" stroke="${INK}" stroke-width="0.6" fill="none"/>`,
    spots: { entry: [84, 38] },
  },
  "dome.desk": {
    body: `
      <path d="M18 14 l70 -4 l14 10 l-4 64 l-76 2 l-6 -36 z" fill="#f3e7cc" stroke="${INK}" stroke-width="0.9"/>
      <path d="M30 12 l8 70 M18 50 l80 -6 M60 10 l-6 76" stroke="${INK}" stroke-width="0.35" opacity="0.5"/>
      ${t(26, 26, "Aurel —", 4.4, 'font-style="italic"')}
      ${t(26, 35, "You stole my comet.", 5, 'font-style="italic"')}
      ${scrawl(26, 44, 60, 4)}
      ${t(26, 66, "I will see you answer for it.", 3.8, 'font-style="italic"')}
      ${t(70, 78, "T. Lisk", 5.2, 'font-style="italic"')}`,
    spots: { comet: [50, 33], signature: [80, 76] },
  },
  "dome.telescope": {
    body: `
      <path d="M8 86 a52 52 0 0 1 104 0" fill="#26304a" stroke="${INK}" stroke-width="1"/>
      <path d="M78 34 l14 -10 l10 18 l-14 8 z" fill="#0e1424" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="90" cy="30" r="0.7" fill="#fff"/><circle cx="94" cy="36" r="0.5" fill="#fff"/><circle cx="86" cy="38" r="0.6" fill="#fff"/>
      <rect x="30" y="42" width="56" height="10" rx="3" fill="${GOLD}" stroke="${INK}" stroke-width="0.9" transform="rotate(-30 58 47)"/>
      <path d="M52 56 l-14 30 M58 56 v30 M64 56 l12 30" stroke="${INK}" stroke-width="1.4"/>
      <rect x="20" y="70" width="16" height="12" fill="#5a3a22" stroke="${INK}" stroke-width="0.8"/>`,
    spots: { shutter: [90, 34] },
  },
  "library.drawer": {
    body: `
      <path d="M10 58 h100 l-8 24 h-84 z" fill="#6b4426" stroke="${INK}" stroke-width="1"/>
      ${paper(28, 10, 64, 60, -3)}
      ${t(42, 22, "LAST WILL", 6, 'font-weight="bold" letter-spacing="0.6"')}
      ${t(36, 30, "To be signed: tomorrow", 3.6, 'font-style="italic"')}
      ${t(36, 40, "The observatory and estate", 3.4)}${t(36, 45, "to Miss Mara Quell.", 3.4)}
      ${t(36, 55, "To my nephew, Desmond Pike,", 3.4)}
      <path d="M35 54 l50 -1.5" stroke="${RED}" stroke-width="1.2"/>
      ${scrawl(36, 61, 46, 2, 3.6)}`,
    spots: { date: [56, 29], struck: [60, 54] },
  },
  "library.coat": {
    body: `
      <path d="M40 12 l20 6 l20 -6 l14 16 l4 56 h-76 l4 -56 z" fill="#3c3430" stroke="${INK}" stroke-width="1"/>
      <path d="M60 18 v66 M52 18 l8 22 l8 -22" stroke="#1d1815" stroke-width="1"/>
      <path d="M68 56 h20 v6 h-20 z" fill="#2a2420" stroke="${INK}" stroke-width="0.7"/>
      ${paper(70, 44, 22, 16, -12)}
      ${t(73, 53, "IOU £", 3.6, 'transform="rotate(-12 81 52)"')}
      ${paper(74, 47, 22, 14, 8)}
      ${t(77, 56, "D. Pike", 3.4, 'font-style="italic" transform="rotate(8 85 54)"')}`,
    spots: { notes: [82, 52] },
  },
  "library.fire": {
    body: `
      <path d="M16 86 v-50 q44 -30 88 0 v50" fill="#4b3a30" stroke="${INK}" stroke-width="1"/>
      <path d="M30 86 v-36 q30 -20 60 0 v36 z" fill="#140e0c"/>
      <path d="M36 82 h48" stroke="#5a2a14" stroke-width="3"/>
      <circle cx="48" cy="79" r="1.6" fill="#d9692a"/><circle cx="58" cy="80" r="1.2" fill="#e88a3a"/><circle cx="66" cy="78" r="1.4" fill="#c4521f"/><circle cx="73" cy="80" r="1" fill="#e88a3a"/>
      <rect x="10" y="30" width="100" height="6" fill="#6b4426" stroke="${INK}" stroke-width="0.8"/>`,
    spots: { embers: [60, 78] },
  },
  "kitchen.cabinet": {
    body: `
      <rect x="14" y="10" width="92" height="74" fill="#7a5a36" stroke="${INK}" stroke-width="1"/>
      <rect x="18" y="14" width="84" height="66" fill="#3a2a1c"/>
      <path d="M18 56 h84" stroke="${INK}" stroke-width="1.4"/>
      <rect x="28" y="30" width="16" height="26" rx="2" fill="#a8c4a0" opacity="0.9" stroke="${INK}" stroke-width="0.7"/>
      <rect x="31" y="24" width="10" height="7" fill="#5a3a22"/>
      ${paper(29, 38, 14, 8)}${t(30.3, 43.6, "VALERIAN", 2.3)}
      <rect x="52" y="30" width="16" height="26" rx="2" fill="#e6d9b8" opacity="0.6" stroke="${INK}" stroke-width="0.7"/>
      <rect x="52" y="43" width="16" height="13" rx="1" fill="#d7b65a" opacity="0.8"/>
      <rect x="55" y="24" width="10" height="7" fill="#5a3a22"/>
      ${paper(53, 34, 14, 7)}${t(53.6, 39, "CAMOMILE", 2.3)}
      <rect x="76" y="30" width="16" height="26" rx="2" fill="#e6efe0" opacity="0.5" stroke="${INK}" stroke-width="0.7"/>
      <rect x="76" y="53" width="16" height="3" fill="${GREEN}"/>
      <path d="M80 30 q-1 8 0 14 M88 31 q1 6 0 11" stroke="${GREEN}" stroke-width="0.9" fill="none"/>
      <rect x="79" y="24" width="10" height="7" fill="#5a3a22"/>
      ${paper(77, 36, 14, 8)}${t(77.7, 40.5, "FOXGLOVE", 2.3)}${t(78.2, 43.2, "tincture", 2.1, 'font-style="italic"')}
      <circle cx="101" cy="46" r="2.4" fill="${GOLD}" stroke="${INK}" stroke-width="0.6"/>
      <path d="M101 46 v3" stroke="${INK}" stroke-width="0.8"/>`,
    spots: { foxglove: [84, 47], valerian: [36, 48], lock: [101, 46] },
  },
  "kitchen.note": {
    body: `
      <rect x="0" y="62" width="120" height="28" fill="#8a6a46"/>
      <path d="M0 62 h120" stroke="${INK}" stroke-width="1"/>
      ${paper(24, 14, 72, 54, 4)}
      ${t(32, 30, "Tea for the Professor,", 5.2, 'font-style="italic" transform="rotate(4 60 41)"')}
      ${t(40, 41, "21:40.", 5.6, 'font-style="italic" transform="rotate(4 60 41)"')}
      ${t(32, 53, "Mara to take up.", 5.2, 'font-style="italic" transform="rotate(4 60 41)"')}
      ${t(70, 63, "— I.C.", 3.6, 'font-style="italic" transform="rotate(4 60 41)"')}`,
    spots: { time: [60, 42] },
  },
  "kitchen.kettle": {
    body: `
      <path d="M36 80 q-6 -30 24 -40 q30 10 24 40 z" fill="#b0743a" stroke="${INK}" stroke-width="1"/>
      <path d="M84 56 l20 -14 l2 4 l-18 16" fill="#b0743a" stroke="${INK}" stroke-width="0.9"/>
      <path d="M46 40 q14 -18 28 0" stroke="${INK}" stroke-width="2" fill="none"/>
      <path d="M40 66 q20 4 40 0" stroke="#e8f0f4" stroke-width="1.2" stroke-dasharray="2 1.5" fill="none"/>
      ${t(88, 72, "water line", 3.2, 'font-style="italic"')}
      <path d="M100 36 q-3 -6 1 -12 q4 -6 0 -12" stroke="${INK}" stroke-width="0.5" fill="none" opacity="0.5"/>`,
    spots: { water: [60, 66] },
  },
  "conservatory.planter": {
    body: `
      <path d="M24 46 h72 l-8 40 h-56 z" fill="#9a5a3a" stroke="${INK}" stroke-width="1"/>
      <ellipse cx="60" cy="46" rx="36" ry="6" fill="#3a2a1c" stroke="${INK}" stroke-width="0.8"/>
      <path d="M48 46 q-4 -18 6 -26 q6 -4 9 2 l4 -8 q3 -3 5 1 l-2 9 q8 0 5 8 l-6 14 z" fill="#e2d2b0" stroke="${INK}" stroke-width="0.9"/>
      <path d="M56 26 q6 6 12 2 M58 34 q5 4 10 0" stroke="${GREEN}" stroke-width="2.4" fill="none" opacity="0.8"/>
      <path d="M30 22 q10 -10 6 -18 M90 20 q-8 -10 -2 -18" stroke="#4a6a30" stroke-width="1.4" fill="none"/>`,
    spots: { stain: [64, 31], glove: [52, 40] },
  },
  "conservatory.orchids": {
    body: `
      <rect x="0" y="0" width="120" height="90" fill="#1c2a32"/>
      <path d="M0 30 h120 M0 60 h120 M40 0 v90 M80 0 v90" stroke="#9fb4c0" stroke-width="1"/>
      <path d="M84 90 q8 -24 30 -34" stroke="#c8b890" stroke-width="3" fill="none" opacity="0.6"/>
      <path d="M24 90 q2 -30 -4 -50 M30 90 q4 -28 12 -44" stroke="#4a6a30" stroke-width="1.4" fill="none"/>
      <circle cx="20" cy="40" r="5" fill="#d6a6c8" stroke="${INK}" stroke-width="0.5"/><circle cx="42" cy="46" r="5" fill="#e4bcd6" stroke="${INK}" stroke-width="0.5"/><circle cx="32" cy="34" r="4" fill="#d6a6c8" stroke="${INK}" stroke-width="0.5"/>`,
    spots: { path: [98, 66] },
  },

  // ── Dead Air ──
  "studio.mic": {
    body: `
      <ellipse cx="60" cy="84" rx="22" ry="3.4" fill="#6a6a6a" stroke="${INK}" stroke-width="0.8"/>
      <path d="M60 84 V26" stroke="#c8c8c8" stroke-width="3"/><path d="M60 84 V26" stroke="${INK}" stroke-width="0.5" opacity="0.6"/>
      <rect x="50" y="10" width="20" height="18" rx="6" fill="#9a9a9a" stroke="${INK}" stroke-width="1"/>
      <path d="M53 14 h14 M53 18 h14 M53 22 h14" stroke="${INK}" stroke-width="0.5"/>
      <ellipse cx="60" cy="52" rx="4" ry="7" fill="#2a1a10" opacity="0.75"/>
      <path d="M57 46 q3 -3 6 0 M56 58 q4 3 8 0" stroke="#2a1a10" stroke-width="0.8" fill="none"/>
      <path d="M60 84 q14 4 26 0 q12 -3 24 4" stroke="#1a1a1a" stroke-width="1.6" fill="none"/>
      <rect x="76" y="80" width="10" height="5" fill="none" stroke="${INK}" stroke-width="0.6" stroke-dasharray="1.2 1"/>
      ${t(70, 76, "no label", 3.2, 'font-style="italic"')}`,
    spots: { grip: [60, 52], lead: [81, 83] },
  },
  "studio.runsheet": {
    body: `
      ${paper(18, 8, 84, 76, -2)}
      ${t(30, 20, "MIDNIGHT HIGHLIFE", 4.6, 'font-weight="bold"')}
      ${scrawl(28, 28, 60, 2)}
      ${t(26, 42, "23:40  Lagoon Moon (long) + medley,", 3.6, 'font-style="italic"')}
      ${t(37, 47.5, "20 min (F. to balcony)", 3.6, 'font-style="italic"')}
      ${t(26, 60, "00:00  Midnight call, live", 3.6, 'font-style="italic"')}
      ${scrawl(28, 70, 56, 2)}`,
    spots: { record: [56, 44], midnight: [56, 59] },
  },
  "studio.jacket": {
    body: `
      <path d="M8 18 l16 6 l16 -6 l10 14 l2 52 h-56 l2 -52 z" fill="#e8e0c8" stroke="${INK}" stroke-width="0.9"/>
      <path d="M24 24 v60" stroke="${INK}" stroke-width="0.6"/>
      <rect x="30" y="54" width="14" height="5" fill="#d8ccb0" stroke="${INK}" stroke-width="0.6"/>
      ${paper(56, 10, 58, 72, 2)}
      ${t(61, 20, "To the auditors —", 3.8, 'font-style="italic"')}
      ${t(61, 30, "Someone in my own office", 3.4, 'font-style="italic"')}
      ${t(61, 35, "has been robbing this", 3.4, 'font-style="italic"')}
      ${t(61, 40, "station for a year.", 3.4, 'font-style="italic"')}
      ${scrawl(61, 47, 44, 2)}
      ${t(61, 60, "On Monday I will give you", 3.4, 'font-style="italic"')}
      ${t(61, 65, "the name and the proof.", 3.4, 'font-style="italic"')}
      ${t(84, 76, "F. A-C.", 3.8, 'font-style="italic"')}`,
    spots: { office: [84, 34], letter: [84, 62] },
  },
  "studio.turntable": {
    body: `
      <rect x="8" y="14" width="104" height="70" rx="4" fill="#5a3a22" stroke="${INK}" stroke-width="1"/>
      <circle cx="52" cy="49" r="30" fill="#141414" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="52" cy="49" r="24" fill="none" stroke="#333" stroke-width="0.4"/><circle cx="52" cy="49" r="18" fill="none" stroke="#333" stroke-width="0.4"/>
      <circle cx="52" cy="49" r="9" fill="${GOLD}"/>${t(46, 50.4, "LAGOON", 2.4)}
      <path d="M98 22 l-24 22 l-6 8" stroke="#c8c8c8" stroke-width="2" fill="none"/>
      <circle cx="98" cy="22" r="4" fill="#888" stroke="${INK}" stroke-width="0.6"/>
      <path d="M66 53 q4 2 8 -2" stroke="${INK}" stroke-width="0.4" fill="none"/>`,
    spots: { groove: [67, 52] },
  },
  "engineering.bench": {
    body: `
      <rect x="0" y="0" width="120" height="56" fill="#b8a888"/>
      <g fill="${INK}" opacity="0.35">${Array.from({ length: 6 }, (_, r) => Array.from({ length: 11 }, (_, c) => `<circle cx="${6 + c * 11}" cy="${6 + r * 9}" r="0.7"/>`).join("")).join("")}</g>
      <path d="M26 14 v8 q0 3 3 3" stroke="#555" stroke-width="1.4" fill="none"/>
      ${paper(14, 28, 30, 10)}${t(16, 35, "FAULTY - DO NOT USE", 2.5, 'font-weight="bold" fill="#9b2f22"')}
      <rect x="0" y="56" width="120" height="34" fill="#6b4a2c" stroke="${INK}" stroke-width="0.8"/>
      ${paper(56, 58, 56, 28, -3)}
      ${t(59, 65, "Tues. Studio B spare mic lead —", 2.7, 'font-style="italic"')}
      ${t(59, 70, "failed electrical inspection.", 2.7, 'font-style="italic"')}
      ${t(59, 75, "DANGEROUS. Tagged, hung on", 2.7, 'font-style="italic"')}
      ${t(59, 80, "the faulty hook.  K.B.", 2.7, 'font-style="italic"')}
      <path d="M8 70 q10 -6 20 2" stroke="#c4521f" stroke-width="1.2" fill="none"/>`,
    spots: { hook: [28, 20], logbook: [84, 72] },
  },
  "engineering.rack": {
    body: `
      <rect x="22" y="6" width="76" height="80" fill="#4a4a46" stroke="${INK}" stroke-width="1"/>
      ${[20, 42, 64]
        .map((y) =>
          [36, 52, 68, 84]
            .map((x) => `<ellipse cx="${x}" cy="${y}" rx="5" ry="8" fill="#f2b45a" opacity="0.85" stroke="${INK}" stroke-width="0.6"/><ellipse cx="${x}" cy="${y}" rx="2" ry="4" fill="#fff3c0"/>`)
            .join(""),
        )
        .join("")}
      <rect x="28" y="76" width="64" height="6" fill="#2a2a28"/>`,
    spots: { valves: [60, 42] },
  },
  "engineering.ladder": {
    body: `
      <rect x="0" y="0" width="120" height="90" fill="#9a8a70"/>
      <rect x="40" y="2" width="40" height="8" fill="#2a2420" stroke="${INK}" stroke-width="0.8"/>
      <path d="M44 90 L48 10 M76 90 L72 10" stroke="#6a6a66" stroke-width="2.4"/>
      ${[20, 32, 44, 56, 68, 80].map((y) => `<path d="M${46 + (90 - y) * 0.05} ${y} H${74 - (90 - y) * 0.05}" stroke="#6a6a66" stroke-width="2"/>`).join("")}
      <path d="M52 56 q3 -2 6 0 M62 44 q3 -2 6 0 M55 68 q3 -2 5 0" stroke="#4a3018" stroke-width="2" fill="none"/>
      <path d="M66 57 l2 2 M54 45 l1.5 2" stroke="#9b4a1f" stroke-width="1.4"/>`,
    spots: { rungs: [60, 56] },
  },
  "office.ledger": {
    body: `
      ${paper(10, 10, 100, 74)}
      <path d="M10 22 h100 M70 10 v74 M90 10 v74" stroke="${INK}" stroke-width="0.6"/>
      ${t(14, 18, "ADVERTISING", 4, 'font-weight="bold"')}${t(72, 18, "£", 4)}${t(92, 18, "rec'd", 3.4)}
      ${["Soap Co.", "Soap Co.", "Odeon", "Odeon", "Rex Cinema"].map((n, i) => t(14, 30 + i * 9, n, 3.6, 'font-style="italic"')).join("")}
      ${["40.0.0", "40.0.0", "25.0.0", "25.0.0", "30.0.0"].map((n, i) => t(73, 30 + i * 9, n, 3.4, 'font-style="italic"')).join("")}
      ${["40.0.0", "22.0.0", "25.0.0", "11.0.0", "14.0.0"].map((n, i) => t(92, 30 + i * 9, n, 3.4, 'font-style="italic"')).join("")}
      <path d="M12 33 q-3 4 0 8 M12 51 q-3 4 0 8" stroke="${RED}" stroke-width="0.6" fill="none"/>
      ${t(78, 80, "— E.M.", 3.6, 'font-style="italic"')}`,
    spots: { entries: [50, 40], hand: [86, 77] },
  },
  "office.memo": {
    body: `
      ${paper(20, 8, 80, 78, 1)}
      ${typed(28, 20, "LAGOON WIRELESS")}${typed(28, 26, "MEMORANDUM")}
      <path d="M28 30 h64" stroke="${INK}" stroke-width="0.5"/>
      ${typed(28, 40, "K. Bankole to be dismissed")}${typed(28, 46, "at month end. Careless with")}${typed(28, 52, "the equipment. I will not")}${typed(28, 58, "have another fire.")}
      ${typed(28, 72, "F. Adeyinka-Cole")}`,
    spots: { memo: [52, 44] },
  },
  "office.basket": {
    body: `
      <path d="M30 34 h60 l-8 52 h-44 z" fill="#8a6a3a" stroke="${INK}" stroke-width="1"/>
      <path d="M36 34 l6 52 M48 34 l2 52 M60 34 v52 M72 34 l-2 52 M84 34 l-6 52" stroke="${INK}" stroke-width="0.4" opacity="0.6"/>
      <path d="M34 34 q10 -16 24 -6 q14 -14 28 2" fill="#1c1c22" stroke="${INK}" stroke-width="0.6"/>
      <path d="M50 14 l18 -4 l2 10 l-9 2 l-2 -3 l-4 4 l-4 1 z" fill="#e8d8b0" stroke="${INK}" stroke-width="0.6"/>
      <path d="M66 26 l12 -2 l1 8 l-14 2 z" fill="#e8d8b0" stroke="${INK}" stroke-width="0.6"/>
      ${t(52, 17, "FAULTY - DO", 2.5, 'font-weight="bold" fill="#9b2f22" transform="rotate(-12 58 15)"')}
      ${t(67, 30.5, "NOT USE. K.B.", 2.1, 'font-weight="bold" fill="#9b2f22" transform="rotate(-8 72 29)"')}`,
    spots: { tag: [62, 20] },
  },
  "office.typewriter": {
    body: `
      ${paper(34, 4, 52, 40)}
      ${typed(38, 14, "Dear Sir, our rates for", 3.2)}${typed(38, 19, "the evening programme are", 3.2)}${typed(38, 24, "as follows, and we", 3.2)}
      <path d="M22 44 h76 l10 30 h-96 z" fill="#2a2a2a" stroke="${INK}" stroke-width="1"/>
      <rect x="18" y="40" width="84" height="6" rx="3" fill="#444" stroke="${INK}" stroke-width="0.6"/>
      ${Array.from({ length: 3 }, (_, r) => Array.from({ length: 10 }, (_, c) => `<circle cx="${30 + c * 6.6 + r * 2}" cy="${54 + r * 6}" r="2" fill="#ddd" stroke="${INK}" stroke-width="0.3"/>`).join("")).join("")}
      <rect x="40" y="74" width="40" height="4" rx="2" fill="#ddd"/>`,
    spots: { page: [60, 22] },
  },
  "bandroom.case": {
    body: `
      <rect x="6" y="40" width="108" height="46" rx="4" fill="#3a2a5a" stroke="${INK}" stroke-width="1"/>
      <rect x="10" y="44" width="100" height="38" rx="3" fill="#7a2a3a"/>
      ${paper(14, 10, 48, 60, -4)}
      ${t(20, 22, "CONTRACT", 4.2, 'font-weight="bold"')}${t(20, 30, "Five (5) further years,", 3, 'font-style="italic"')}${t(20, 35, "exclusive to Lagoon", 3, 'font-style="italic"')}${t(20, 40, "Wireless.", 3, 'font-style="italic"')}${scrawl(20, 47, 34, 3, 3.6)}
      ${paper(62, 14, 50, 52, 5)}
      ${t(66, 24, "LONDON", 4, 'font-weight="bold"')}${t(66, 31, "We would sign you", 3, 'font-style="italic"')}${t(66, 36, "if Mr Adeyinka-Cole", 3, 'font-style="italic"')}${t(66, 41, "will release you.", 3, 'font-style="italic"')}`,
    spots: { term: [36, 33], offer: [86, 36] },
  },
  "bandroom.piano": {
    body: `
      <rect x="0" y="66" width="120" height="24" fill="#2a1a12"/>
      ${paper(54, 12, 54, 58, 6, "#e4d4b0")}
      ${t(60, 24, "Lagoon Moon", 4.2, 'font-style="italic" transform="rotate(6 81 41)"')}
      <g transform="rotate(6 81 41)">${[32, 40, 48].map((y) => `<path d="M58 ${y} h44 M58 ${y + 1.4} h44 M58 ${y + 2.8} h44" stroke="${INK}" stroke-width="0.3"/>`).join("")}</g>
      ${t(68, 64, "S. Addo, Accra, 1954", 3.2, 'font-style="italic" transform="rotate(6 81 41)"')}
      ${paper(12, 8, 54, 60, -4)}
      ${t(18, 18, "LAGOON MOON", 4.4, 'font-weight="bold"')}
      ${t(18, 24, "Words and music by", 2.8)}${t(18, 28, "Femi Adeyinka-Cole", 3.2, 'font-style="italic"')}
      ${[36, 46, 56].map((y) => `<path d="M16 ${y} h46 M16 ${y + 1.6} h46 M16 ${y + 3.2} h46" stroke="${INK}" stroke-width="0.3"/>`).join("")}`,
    spots: { older: [88, 60], credit: [38, 26] },
  },
  "bandroom.window": {
    body: `
      <rect x="10" y="6" width="100" height="78" fill="#0e1830" stroke="${INK}" stroke-width="2"/>
      <path d="M60 6 v78 M10 45 h100" stroke="#6b4a2c" stroke-width="2"/>
      <path d="M80 80 L86 14 L92 80 M82 60 h8 M83.5 40 h5" stroke="#9aa4b8" stroke-width="1" fill="none"/>
      <circle cx="86" cy="14" r="1.6" fill="${RED}"/>
      <circle cx="84" cy="34" r="2.2" fill="#ffe08a" opacity="0.9"/>
      <rect x="10" y="74" width="100" height="10" fill="#1a1410"/>`,
    spots: { view: [86, 36] },
  },
};

export function clueArt(objectId: string): ClueArt | null {
  return ART[objectId] ?? null;
}

/** The full SVG for a card. */
export function clueSvg(objectId: string, label: string): string {
  const a = ART[objectId];
  const body = a?.body ?? `<rect x="30" y="20" width="60" height="50" fill="#e6d9b8" stroke="${INK}"/>`;
  return `<svg viewBox="0 0 ${ART_W} ${ART_H}" role="img" aria-label="${label.replace(/"/g, "&quot;")}" xmlns="http://www.w3.org/2000/svg">
    <defs><radialGradient id="vignette" cx="50%" cy="45%" r="70%"><stop offset="60%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity="0.35"/></radialGradient></defs>
    <rect width="${ART_W}" height="${ART_H}" fill="#e9dcbd"/>
    ${body}
    <rect width="${ART_W}" height="${ART_H}" fill="url(#vignette)" pointer-events="none"/>
  </svg>`;
}
