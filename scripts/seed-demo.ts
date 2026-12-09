/**
 * Demo company: 50 staff across a head office and an operations site, with
 * ten weeks of shifts and check-ins, leave, two paid payroll months, an
 * appraisal cycle, surveys, courses, policies, documents and HR requests.
 *
 *   npm run db:seed:demo            # empty database only
 *   npm run db:seed:demo -- --reset # wipes all company data first
 *
 * Attendance, leave balances and payroll are produced by the same code the app
 * uses (recomputeAttendance, accrueLeave, buildInputs → calculate → approve),
 * so the demo figures are real calculations, not typed-in numbers.
 * Every name is invented.
 */
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { q, tx, ymd } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";
import { accrueLeave, recomputeAttendance, today } from "../src/lib/hr/store";
import { approve, buildInputs, calculate, ensurePeriod, markPaid } from "../src/lib/payroll/run";
import { addDays, addMonths, daysBetween, weekday, zonedToUtc } from "../src/lib/time";
import { competencyScore, objectivesScore, overall, type Competency, type Question } from "../src/lib/hr/performance";

const PASSWORD = "Demo-2026!";
const TZ = "Africa/Cairo";

// ---------------------------------------------------------------- deterministic randomness
let seed = 20261209;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const chance = (p: number) => rnd() < p;
const between = (a: number, b: number) => Math.floor(a + rnd() * (b - a + 1));
const pickOne = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];

// ---------------------------------------------------------------- reference data
const MALE: [string, string][] = [["Ahmed", "أحمد"], ["Mohamed", "محمد"], ["Mahmoud", "محمود"], ["Omar", "عمر"], ["Karim", "كريم"], ["Youssef", "يوسف"], ["Mostafa", "مصطفى"],
  ["Tarek", "طارق"], ["Hossam", "حسام"], ["Amr", "عمرو"], ["Sherif", "شريف"], ["Khaled", "خالد"], ["Hany", "هاني"], ["Islam", "إسلام"], ["Wael", "وائل"], ["Ibrahim", "إبراهيم"],
  ["Mina", "مينا"], ["Bassem", "باسم"], ["Ramy", "رامي"], ["Adel", "عادل"], ["Saeed", "سعيد"], ["Ali", "علي"], ["Hassan", "حسن"], ["Sameh", "سامح"]];
const FEMALE: [string, string][] = [["Nour", "نور"], ["Mariam", "مريم"], ["Salma", "سلمى"], ["Yasmin", "ياسمين"], ["Heba", "هبة"], ["Dina", "دينا"], ["Rana", "رنا"],
  ["Aya", "آية"], ["Mai", "مي"], ["Nada", "ندى"], ["Sara", "سارة"], ["Reem", "ريم"], ["Marina", "مارينا"], ["Hana", "هناء"], ["Laila", "ليلى"], ["Farida", "فريدة"]];
const FAMILY: [string, string][] = [["Hassan", "حسن"], ["El-Sayed", "السيد"], ["Abdelrahman", "عبد الرحمن"], ["Mansour", "منصور"], ["Fawzy", "فوزي"], ["Gaber", "جابر"],
  ["Soliman", "سليمان"], ["Farouk", "فاروق"], ["Nabil", "نبيل"], ["Shawky", "شوقي"], ["Ragab", "رجب"], ["Zaki", "زكي"], ["Helmy", "حلمي"], ["Kamel", "كامل"],
  ["Youssef", "يوسف"], ["Aziz", "عزيز"], ["Lotfy", "لطفي"], ["Hamdy", "حمدي"], ["Saad", "سعد"], ["Rizk", "رزق"]];

const DEPTS = [
  ["EXEC", "Executive Office", "الإدارة التنفيذية"], ["HR", "Human Resources", "الموارد البشرية"], ["FIN", "Finance", "المالية"], ["IT", "Information Technology", "تكنولوجيا المعلومات"],
  ["SALES", "Sales and Marketing", "المبيعات والتسويق"], ["OPS", "Operations", "العمليات"], ["FO", "Front Office", "المكتب الأمامي"], ["HK", "Housekeeping", "الإشراف الداخلي"],
  ["FB", "Food and Beverage", "الأغذية والمشروبات"], ["ENG", "Maintenance", "الصيانة"], ["SEC", "Security", "الأمن"],
] as const;

type Spec = { dept: string; job: [string, string, string]; n: number; site: "HQ" | "OPS"; pay: [number, number]; head?: boolean; email?: string; shift?: "office" | "rota" };
const STAFF: Spec[] = [
  { dept: "EXEC", job: ["CEO", "Chief Executive Officer", "الرئيس التنفيذي"], n: 1, site: "HQ", pay: [180000, 180000], head: true, email: "ceo@demo.local", shift: "office" },
  { dept: "HR", job: ["HRM", "HR Manager", "مدير الموارد البشرية"], n: 1, site: "HQ", pay: [55000, 55000], head: true, email: "hr@demo.local", shift: "office" },
  { dept: "HR", job: ["HRO", "HR Officer", "أخصائي موارد بشرية"], n: 2, site: "HQ", pay: [14000, 17000], shift: "office" },
  { dept: "FIN", job: ["FINM", "Finance Manager", "المدير المالي"], n: 1, site: "HQ", pay: [60000, 60000], head: true, email: "finance@demo.local", shift: "office" },
  { dept: "FIN", job: ["ACC", "Accountant", "محاسب"], n: 2, site: "HQ", pay: [13000, 16000], shift: "office" },
  { dept: "IT", job: ["ITM", "IT Lead", "رئيس تكنولوجيا المعلومات"], n: 1, site: "HQ", pay: [38000, 38000], head: true, shift: "office" },
  { dept: "IT", job: ["ITS", "IT Support", "دعم فني"], n: 1, site: "HQ", pay: [12000, 12000], shift: "office" },
  { dept: "SALES", job: ["SALM", "Sales Manager", "مدير المبيعات"], n: 1, site: "HQ", pay: [45000, 45000], head: true, shift: "office" },
  { dept: "SALES", job: ["SALE", "Sales Executive", "مسؤول مبيعات"], n: 3, site: "HQ", pay: [11000, 15000], shift: "office" },
  { dept: "OPS", job: ["OPSM", "Operations Manager", "مدير العمليات"], n: 1, site: "OPS", pay: [52000, 52000], head: true, email: "ops.manager@demo.local", shift: "office" },
  { dept: "FO", job: ["FOS", "Front Office Supervisor", "مشرف المكتب الأمامي"], n: 1, site: "OPS", pay: [20000, 20000], head: true, shift: "rota" },
  { dept: "FO", job: ["FOA", "Front Office Agent", "موظف استقبال"], n: 6, site: "OPS", pay: [9000, 11000], shift: "rota" },
  { dept: "HK", job: ["HKS", "Housekeeping Supervisor", "مشرف الإشراف الداخلي"], n: 1, site: "OPS", pay: [17000, 17000], head: true, shift: "rota" },
  { dept: "HK", job: ["HKA", "Room Attendant", "عامل غرف"], n: 8, site: "OPS", pay: [7000, 8500], shift: "rota" },
  { dept: "FB", job: ["FBS", "F&B Supervisor", "مشرف الأغذية والمشروبات"], n: 1, site: "OPS", pay: [18000, 18000], head: true, shift: "rota" },
  { dept: "FB", job: ["FBW", "Waiter", "نادل"], n: 5, site: "OPS", pay: [7500, 9000], shift: "rota" },
  { dept: "FB", job: ["COOK", "Cook", "طاهٍ"], n: 3, site: "OPS", pay: [9500, 12000], shift: "rota" },
  { dept: "ENG", job: ["ENGS", "Maintenance Supervisor", "مشرف الصيانة"], n: 1, site: "OPS", pay: [19000, 19000], head: true, shift: "rota" },
  { dept: "ENG", job: ["TECH", "Technician", "فني صيانة"], n: 4, site: "OPS", pay: [9000, 11500], shift: "rota" },
  { dept: "SEC", job: ["SECS", "Security Supervisor", "مشرف الأمن"], n: 1, site: "OPS", pay: [15000, 15000], head: true, shift: "rota" },
  { dept: "SEC", job: ["GRD", "Security Guard", "فرد أمن"], n: 5, site: "OPS", pay: [7000, 8000], shift: "rota" },
];

const COMPETENCIES: Competency[] = [
  { code: "quality", name: "Quality of work", name_ar: "جودة العمل", weight: 20 },
  { code: "productivity", name: "Productivity", name_ar: "الإنتاجية", weight: 20 },
  { code: "teamwork", name: "Teamwork", name_ar: "العمل الجماعي", weight: 20 },
  { code: "communication", name: "Communication", name_ar: "التواصل", weight: 20 },
  { code: "discipline", name: "Attendance & discipline", name_ar: "الانضباط والالتزام", weight: 20 },
];

/** A one-page PDF saying it is a demo copy, so every stored document opens. */
function demoPdf(title: string): Buffer {
  const text = `(${title.replace(/[()\\]/g, "")} - DEMO COPY)`;
  const stream = `BT /F1 18 Tf 72 720 Td ${text} Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** A 96×96 avatar PNG: a coloured square with a lighter head-and-shoulders shape. */
function avatarPng(hue: number): Buffer {
  const W = 96;
  const hsl = (h: number, l: number) => { const a = 0.45 * Math.min(l, 1 - l); const f = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); }; return [f(0), f(8), f(4)]; };
  const bg = hsl(hue, 0.42), fg = hsl(hue, 0.82);
  const raw = Buffer.alloc((W * 3 + 1) * W);
  for (let y = 0; y < W; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      const head = (x - 48) ** 2 + (y - 38) ** 2 < 17 ** 2;
      const body = y > 62 && (x - 48) ** 2 + (y - 100) ** 2 < 36 ** 2;
      const c = head || body ? fg : bg;
      raw.set(c, y * (W * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "latin1"), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(W, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function storePhoto(employeeId: number, code: string): Promise<number> {
  const buf = avatarPng((employeeId * 47) % 360);
  const r = await q<{ id: string }>(
    `INSERT INTO files (filename, mime, size_bytes, sha256, content, visibility, employee_id) VALUES ($1,'image/png',$2,$3,$4,'employee',$5) RETURNING id`,
    [`${code}_photo.png`, buf.length, createHash("sha256").update(buf).digest("hex"), buf, employeeId]);
  return Number(r[0].id);
}

async function storePdf(title: string, visibility: "employee" | "hr" | "public", employeeId: number | null): Promise<number> {
  const buf = demoPdf(title);
  const r = await q<{ id: string }>(
    `INSERT INTO files (filename, mime, size_bytes, sha256, content, visibility, employee_id) VALUES ($1,'application/pdf',$2,$3,$4,$5,$6) RETURNING id`,
    [`${title.replace(/[^\w -]/g, "").replace(/ +/g, "_")}.pdf`, buf.length, createHash("sha256").update(buf).digest("hex"), buf, visibility, employeeId]);
  return Number(r[0].id);
}

const COMPANY_TABLES = ["audit_log", "policy_acks", "policies", "enrollments", "course_lessons", "courses", "survey_responses", "survey_participation", "surveys",
  "objective_updates", "objectives", "appraisals", "appraisal_cycles", "hr_requests", "payslips", "loans", "payroll_inputs", "payroll_periods", "employee_documents",
  "attendance_days", "punches", "devices", "face_profiles", "consents", "shifts", "shift_templates", "leave_requests", "leave_ledger", "public_holidays",
  "contract_allowances", "contracts", "users", "employees", "jobs", "departments", "sites", "files"];

async function main() {
  const reset = process.argv.includes("--reset");
  const [{ n }] = await q<{ n: string }>("SELECT count(*)::text AS n FROM employees");
  if (Number(n) > 0 && !reset) { console.error("The database already has employees. Run with --reset to wipe company data and reseed."); process.exit(1); }
  if (reset) await q(`TRUNCATE ${COMPANY_TABLES.join(", ")} RESTART IDENTITY CASCADE`);

  const now = new Date();
  const day0 = today(TZ);
  const from = "2026-10-01" < day0 ? "2026-10-01" : addDays(day0, -70);
  console.log(`Seeding demo company, today ${day0} (Cairo), history from ${from}`);

  // ------------------------------------------------------------ sites, org, templates, holidays
  const [hq] = await q<{ id: string }>(`INSERT INTO sites (code, name, name_ar, latitude, longitude, geofence_m, weekly_rest_days, usali_cost_centre)
    VALUES ('HQ', 'Head Office, New Cairo', 'المقر الرئيسي، القاهرة الجديدة', 30.0262, 31.4920, 150, '{5,6}', 'HQ') RETURNING id`);
  const [ops] = await q<{ id: string }>(`INSERT INTO sites (code, name, name_ar, latitude, longitude, geofence_m, weekly_rest_days, usali_cost_centre)
    VALUES ('RSO', 'Red Sea Operations, Hurghada', 'عمليات البحر الأحمر، الغردقة', 27.1835, 33.8273, 400, '{5}', 'RSO') RETURNING id`);
  const SITE = { HQ: { id: Number(hq.id), lat: 30.0262, lng: 31.492 }, OPS: { id: Number(ops.id), lat: 27.1835, lng: 33.8273 } };

  const deptId: Record<string, number> = {};
  for (const [code, name, ar] of DEPTS) {
    const parent = ["FO", "HK", "FB", "ENG", "SEC"].includes(code) ? deptId.OPS : null;
    deptId[code] = Number((await q<{ id: string }>("INSERT INTO departments (code, name, name_ar, parent_id) VALUES ($1,$2,$3,$4) RETURNING id", [code, name, ar, parent]))[0].id);
  }
  const jobId: Record<string, number> = {};
  for (const s of STAFF) jobId[s.job[0]] = Number((await q<{ id: string }>("INSERT INTO jobs (code, title, title_ar, department_id, budget_headcount) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [s.job[0], s.job[1], s.job[2], deptId[s.dept], s.n + (s.head ? 0 : s.dept === "HK" || s.dept === "FB" ? 1 : 0)]))[0].id);

  const TPL = { OFF: ["09:00", "17:00", 60], M: ["07:00", "15:00", 30], E: ["15:00", "23:00", 30], N: ["23:00", "07:00", 30] } as const;
  await q(`INSERT INTO shift_templates (code, name, starts_at, ends_at, break_minutes) VALUES
    ('OFF', 'Office 09–17', '09:00', '17:00', 60), ('M', 'Morning 07–15', '07:00', '15:00', 30), ('E', 'Evening 15–23', '15:00', '23:00', 30), ('N', 'Night 23–07', '23:00', '07:00', 30)`);
  await q(`INSERT INTO public_holidays (day, name, name_ar) VALUES
    ('2026-01-07', 'Coptic Christmas', 'عيد الميلاد المجيد'), ('2026-01-25', 'Revolution Day', 'عيد ثورة ٢٥ يناير'), ('2026-04-25', 'Sinai Liberation Day', 'عيد تحرير سيناء'),
    ('2026-05-01', 'Labour Day', 'عيد العمال'), ('2026-06-30', 'June 30 Revolution', 'ذكرى ثورة ٣٠ يونيو'), ('2026-07-23', 'July 23 Revolution', 'عيد ثورة ٢٣ يوليو'),
    ('2026-10-06', 'Armed Forces Day', 'عيد القوات المسلحة'), ('2027-01-07', 'Coptic Christmas', 'عيد الميلاد المجيد'), ('2027-01-25', 'Revolution Day', 'عيد ثورة ٢٥ يناير')`);
  await q("INSERT INTO devices (serial, site_id, name, last_seen_at, last_ip) VALUES ('ZK-HQ-0001', $1, 'Lobby face clock', now() - interval '3 minutes', '10.0.1.20'), ('ZK-RSO-0001', $2, 'Staff entrance', now() - interval '1 minute', '10.0.2.20'), ('ZK-RSO-0002', $2, 'Kitchen door', now() - interval '2 hours', '10.0.2.21')", [SITE.HQ.id, SITE.OPS.id]);

  // ------------------------------------------------------------ employees and contracts
  type Emp = { id: number; code: string; name: string; spec: Spec; head: boolean; site: "HQ" | "OPS"; hire: string; gender: "male" | "female"; rest: number; group: number };
  const emps: Emp[] = [];
  const usedNames = new Set<string>();
  let num = 1;
  const headOf: Record<string, number> = {};
  for (const s of STAFF) {
    for (let i = 0; i < s.n; i++) {
      const female = s.dept === "HR" || s.dept === "FO" ? chance(0.6) : s.dept === "SEC" || s.dept === "ENG" ? false : chance(0.35);
      let first: [string, string], fam: [string, string], fam2: [string, string];
      do { first = pickOne(female ? FEMALE : MALE); fam = pickOne(FAMILY); fam2 = pickOne(FAMILY); } while (usedNames.has(first[0] + fam[0]) || fam[0] === fam2[0]);
      usedNames.add(first[0] + fam[0]);
      const code = `E${String(num).padStart(3, "0")}`;
      const head = !!s.head;
      // Hire dates: leaders long ago, a few recent joiners still on probation.
      const recent = !head && chance(0.12);
      const hire = recent ? addDays("2026-09-20", -between(0, 40)) : `${between(head ? 2014 : 2017, 2025)}-${String(between(1, 12)).padStart(2, "0")}-${String(between(1, 28)).padStart(2, "0")}`;
      const birthYear = between(head ? 1972 : 1985, head ? 1985 : 2002);
      const manager = s.dept === "EXEC" ? null : head ? (["FO", "HK", "FB", "ENG", "SEC"].includes(s.dept) ? headOf.OPS : headOf.EXEC) : headOf[s.dept];
      const nid = `${birthYear < 2000 ? 2 : 3}${String(birthYear % 100).padStart(2, "0")}${String(between(1, 12)).padStart(2, "0")}${String(between(1, 28)).padStart(2, "0")}${String(between(1, 35)).padStart(2, "0")}${String(between(1000, 9999))}${between(1, 9)}`;
      const r = await q<{ id: string }>(
        `INSERT INTO employees (code, device_pin, name, name_ar, email, phone, national_id, birth_date, gender, marital_status, address, emergency_contact_name, emergency_contact_phone,
           military_status, education, hire_date, site_id, department_id, job_id, manager_id, payout_method, bank_name, bank_account, wallet_number, si_number)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) RETURNING id`,
        [code, num, `${first[0]} ${fam[0]}`, `${first[1]} ${fam[1]}`, s.email ?? (i === 0 && s.job[0] === "FOA" ? "employee@demo.local" : `${first[0].toLowerCase()}.${fam[0].toLowerCase().replace(/[^a-z]/g, "")}@demo.local`),
          `+2010${between(10000000, 99999999)}`, nid.slice(0, 14), `${birthYear}-${String(between(1, 12)).padStart(2, "0")}-${String(between(1, 28)).padStart(2, "0")}`,
          female ? "female" : "male", pickOne(["single", "married", "married"]), s.site === "HQ" ? "New Cairo, Cairo" : "El Kawther, Hurghada",
          `${pickOne(MALE)[0]} ${fam2[0]}`, `+2011${between(10000000, 99999999)}`, female ? "" : pickOne(["Completed", "Exempted", "Completed"]),
          head ? "Bachelor's degree" : pickOne(["Bachelor's degree", "Technical diploma", "Hotel institute", "Secondary school"]), hire, SITE[s.site].id, deptId[s.dept],
          jobId[s.job[0]], manager ?? null, s.pay[0] < 9000 && chance(0.5) ? "wallet" : "bank", pickOne(["CIB", "Banque Misr", "National Bank of Egypt", "QNB"]),
          `EG${between(10, 99)}00${between(10000000, 99999999)}${between(1000000, 9999999)}`, `010${between(10000000, 99999999)}`, String(between(10000000, 99999999))]);
      const id = Number(r[0].id);
      if (head) headOf[s.dept] = id;
      emps.push({ id, code, name: `${first[0]} ${fam[0]}`, spec: s, head, site: s.site, hire, gender: female ? "female" : "male", rest: num % 7, group: num % 3 });
      // Contract: open-ended unless seasonal; probation for new joiners; a yearly raise row for long-servers.
      const pay = Math.round(between(s.pay[0], s.pay[1]) / 50) * 50 * 100;
      const seasonal = !head && s.site === "OPS" && chance(0.1);
      const kind = seasonal ? "fixed_term" : "permanent";
      const ends = seasonal ? pickOne(["2026-12-31", "2027-03-31", "2027-04-30"]) : null;
      const prob = recent ? addDays(addMonths(hire, 3), -1) : null;
      const c1 = await q<{ id: string }>(`INSERT INTO contracts (employee_id, kind, starts_on, ends_on, probation_ends_on, fixed_term_reason, base_pay_minor, insured_wage_minor, job_id, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [id, kind, hire, ends, prob, seasonal ? "Winter season peak" : "",
          seasonal || hire >= "2025-01-01" ? pay : Math.round(pay / 1.08 / 100) * 100, null, jobId[s.job[0]], "Starting contract"]);
      let current = Number(c1[0].id);
      if (!seasonal && hire < "2025-01-01") {
        const raiseDay = `2026-${hire.slice(5, 7)}-${hire.slice(8, 10)}` <= day0 ? `2026-${hire.slice(5, 7)}-${hire.slice(8, 10)}` : `2025-${hire.slice(5, 7)}-${hire.slice(8, 10)}`;
        current = Number((await q<{ id: string }>("INSERT INTO contracts (employee_id, kind, starts_on, base_pay_minor, job_id, note) VALUES ($1,'permanent',$2,$3,$4,'Yearly raise 8%') RETURNING id",
          [id, raiseDay, pay, jobId[s.job[0]]]))[0].id);
      }
      const allowances: [string, string, string, number, boolean, boolean][] = [];
      if (s.site === "OPS") allowances.push(["TRANSPORT", "Transport", "بدل انتقال", 60000, true, false], ["MEAL", "Meals", "بدل وجبات", 50000, false, false]);
      if (head) allowances.push(["HOUSING", "Housing", "بدل سكن", s.dept === "EXEC" ? 1500000 : 300000, true, false]);
      if (s.dept === "FO" || s.dept === "SALES") allowances.push(["LANG", "Language", "بدل لغة", 40000, true, true]);
      for (const c of [Number(c1[0].id), current].filter((v, i, a) => a.indexOf(v) === i))
        for (const a of allowances) await q("INSERT INTO contract_allowances (contract_id, code, name, name_ar, amount_minor, taxable, insurable) VALUES ($1,$2,$3,$4,$5,$6,$7)", [c, ...a]);
      num++;
    }
  }
  // A contract that is about to end, and a raise that is about to fall due: both show as dashboard alerts.
  const seasonalOne = emps.find((e) => e.spec.job[0] === "HKA" && !e.head)!;
  await q("UPDATE contracts SET kind = 'fixed_term', ends_on = $2, fixed_term_reason = 'Winter season peak' WHERE employee_id = $1", [seasonalOne.id, addDays(day0, 22)]);
  console.log(`  ${emps.length} employees`);

  // ------------------------------------------------------------ logins
  const hash = await hashPassword(PASSWORD);
  const byEmail = async (email: string) => (await q<{ id: string }>("SELECT id FROM employees WHERE email = $1", [email]))[0]?.id ?? null;
  const userIds: Record<string, number> = {};
  for (const [email, role, name] of [["admin@demo.local", "admin", "System Admin"], ["ceo@demo.local", "executive", ""], ["hr@demo.local", "hr", ""],
    ["finance@demo.local", "finance", ""], ["ops.manager@demo.local", "manager", ""], ["employee@demo.local", "employee", ""]] as const) {
    const eid = email === "admin@demo.local" ? null : await byEmail(email);
    const nm = name || (await q<{ name: string }>("SELECT name FROM employees WHERE id = $1", [eid]))[0].name;
    userIds[role] = Number((await q<{ id: string }>("INSERT INTO users (email, name, password_hash, role, employee_id, last_login_at) VALUES ($1,$2,$3,$4,$5, now() - interval '1 day') RETURNING id", [email, nm, hash, role, eid]))[0].id);
  }
  // Supervisors get manager logins so their teams' approvals have an owner.
  for (const e of emps.filter((x) => x.head && !["EXEC", "HR", "FIN", "OPS"].includes(x.spec.dept)))
    await q("INSERT INTO users (email, name, password_hash, role, employee_id) SELECT email, name, $2, 'manager', id FROM employees WHERE id = $1", [e.id, hash]);
  const employeeUserEmp = Number(await byEmail("employee@demo.local"));

  // ------------------------------------------------------------ consent and faces (resort staff check in by phone)
  for (const e of emps) {
    await q("INSERT INTO consents (employee_id, kind, text_version) VALUES ($1,'location','2026-12-v1'), ($1,'selfie','2026-12-v1')", [e.id]);
    if (chance(0.85)) {
      await q("INSERT INTO consents (employee_id, kind, text_version) VALUES ($1,'face','2026-12-v1')", [e.id]);
      const d = Array.from({ length: 128 }, () => Number((rnd() * 0.4 - 0.2).toFixed(4)));
      await q("INSERT INTO face_profiles (employee_id, descriptor, samples) VALUES ($1,$2,3)", [e.id, d]);
    }
  }

  // ------------------------------------------------------------ shifts (to the end of next week)
  const until = addDays(day0, 7);
  const tplId = Object.fromEntries((await q<{ id: string; code: string }>("SELECT id, code FROM shift_templates")).map((r) => [r.code, Number(r.id)]));
  const shiftRows: [number, string, number, Date, Date, number, number][] = [];
  for (const e of emps) for (const day of daysBetween(e.hire > from ? e.hire : from, until)) {
    const wd = weekday(day);
    let code: keyof typeof TPL | null;
    if (e.spec.shift === "office") code = wd === 5 || wd === 6 ? null : "OFF";
    else {
      if (wd === e.rest) code = null;
      else {
        const week = Math.floor((Date.parse(day) / 86400000 + 4) / 7);
        const rota = (["M", "E", "N"] as const)[(week + e.group) % 3];
        code = e.head ? "M" : e.spec.dept === "SEC" ? rota : rota === "N" && e.spec.dept !== "FO" ? "M" : rota;
      }
    }
    if (!code) continue;
    const [s, en, br] = TPL[code];
    const startsAt = zonedToUtc(day, s, TZ);
    const endsAt = zonedToUtc(en <= s ? addDays(day, 1) : day, en, TZ);
    shiftRows.push([e.id, day, SITE[e.site].id, startsAt, endsAt, br, tplId[code]]);
  }
  for (let i = 0; i < shiftRows.length; i += 1000) {
    const chunk = shiftRows.slice(i, i + 1000);
    await q(`INSERT INTO shifts (employee_id, day, site_id, starts_at, ends_at, break_minutes, template_id, published)
             SELECT *, true FROM unnest($1::bigint[], $2::date[], $3::bigint[], $4::timestamptz[], $5::timestamptz[], $6::int[], $7::bigint[])`,
      [0, 1, 2, 3, 4, 5, 6].map((k) => chunk.map((r) => r[k])));
  }
  // The coming week of the operations site is still a draft, so the "publish" step can be shown.
  await q("UPDATE shifts SET published = false WHERE site_id = $1 AND day > $2", [SITE.OPS.id, addDays(day0, 2)]);
  console.log(`  ${shiftRows.length} shifts`);

  // ------------------------------------------------------------ leave (before punches: nobody clocks in on leave)
  const leaveDays = new Map<number, Set<string>>();
  const addLeave = async (e: Emp, code: string, start: string, days: number, status: "approved" | "pending" | "rejected", reason: string) => {
    const end = addDays(start, days - 1);
    const r = await q<{ id: string }>(`INSERT INTO leave_requests (employee_id, leave_code, starts_on, ends_on, days, reason, status, decided_by, decided_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $7 = 'pending' THEN NULL ELSE now() END) RETURNING id`,
      [e.id, code, start, end, days, reason, status, status === "pending" ? null : userIds.manager]);
    if (status === "approved") {
      if (code === "annual" || code === "emergency") await q("INSERT INTO leave_ledger (employee_id, day, days, kind, request_id) VALUES ($1,$2,$3,'taken',$4)", [e.id, start, -days, r[0].id]);
      const set = leaveDays.get(e.id) ?? new Set<string>();
      for (const d of daysBetween(start, end)) set.add(d);
      leaveDays.set(e.id, set);
    }
  };
  const pool = emps.filter((e) => e.hire < "2026-06-01");
  for (let i = 0; i < 16; i++) {
    const e = pickOne(pool);
    const start = addDays(from, between(3, 55));
    if (leaveDays.get(e.id)?.has(start)) continue;
    const kind = pickOne(["annual", "annual", "annual", "sick", "emergency"]);
    await addLeave(e, kind, start, kind === "annual" ? between(2, 6) : between(1, 2), "approved", kind === "sick" ? "Flu" : kind === "emergency" ? "Family matter" : "Family trip");
  }
  for (const e of [pickOne(pool), pickOne(pool), pickOne(pool)]) await addLeave(e, "annual", addDays(day0, between(1, 5)), between(2, 4), "approved", "Holiday");
  const opsTeam = emps.filter((e) => e.site === "OPS" && !e.head && e.id !== employeeUserEmp);
  for (let i = 0; i < 4; i++) { const e = opsTeam[i * 5]; await addLeave(e, pickOne(["annual", "annual", "emergency"]), addDays(day0, between(4, 20)), between(1, 4), "pending", pickOne(["Wedding", "Visit family in Assiut", "Personal errand", "Rest"])); }
  await addLeave(opsTeam[3], "annual", addDays(day0, 2), 5, "rejected", "Trip");
  await q("UPDATE leave_requests SET decision_note = 'Peak week, please choose other dates' WHERE status = 'rejected'");
  for (const p of daysBetween("2026-01-01", day0).filter((d) => d.endsWith("-01")).map((d) => d.slice(0, 7))) await accrueLeave(p);
  await q("INSERT INTO leave_ledger (employee_id, day, days, kind, note) SELECT id, '2026-01-01', 3, 'carry_over', 'Carried from 2025' FROM employees WHERE hire_date < '2025-06-01' AND id % 4 = 0");

  // ------------------------------------------------------------ check-ins
  const pRows: [number, Date, string, string, number, number | null, number | null, number | null, number | null, number | null, string, string[], number | null][] = [];
  const shifts = await q<{ employee_id: string; day: Date; starts_at: Date; ends_at: Date; site_id: string }>("SELECT employee_id, day, starts_at, ends_at, site_id FROM shifts WHERE day <= $1 ORDER BY day", [day0]);
  const empById = new Map(emps.map((e) => [e.id, e]));
  const devHq = Number((await q<{ id: string }>("SELECT id FROM devices WHERE serial = 'ZK-HQ-0001'"))[0].id);
  const devOps = Number((await q<{ id: string }>("SELECT id FROM devices WHERE serial = 'ZK-RSO-0001'"))[0].id);
  const holidays = new Set((await q<{ day: Date }>("SELECT day FROM public_holidays")).map((h) => ymd(h.day)));
  let flaggedLeft = 9;
  for (const s of shifts) {
    const e = empById.get(Number(s.employee_id))!;
    const day = ymd(s.day);
    if (leaveDays.get(e.id)?.has(day) || (holidays.has(day) && e.site === "HQ")) continue;
    if (chance(0.015)) continue; // absent
    const late = chance(0.08) ? between(12, 45) : between(-12, 6);
    const tIn = new Date(s.starts_at.getTime() + late * 60000);
    if (tIn > now) continue;
    const extra = chance(0.1) ? between(35, 120) : chance(0.03) ? -between(20, 60) : between(-3, 12);
    const tOut = new Date(s.ends_at.getTime() + extra * 60000);
    const site = SITE[e.site];
    const phone = e.site === "OPS" && chance(0.3);
    for (const [at, dir] of [[tIn, "in"], [tOut, "out"]] as const) {
      if (at > now || (dir === "out" && chance(0.004))) continue;
      if (!phone) { pRows.push([e.id, at, dir, "device", site.id, e.site === "HQ" ? devHq : devOps, null, null, null, null, "accepted", [], 15]); continue; }
      const recent = day >= addDays(day0, -6);
      const bad = recent && flaggedLeft > 0 && chance(0.12);
      if (bad) flaggedLeft--;
      const flag = bad ? pickOne(["outside_geofence", "poor_accuracy", "face_mismatch"]) : null;
      const dist = flag === "outside_geofence" ? between(700, 2500) : between(5, 180);
      const dLat = (dist / 111320) * (chance(0.5) ? 1 : -1);
      pRows.push([e.id, at, dir, "phone", site.id, null, site.lat + dLat, site.lng, flag === "poor_accuracy" ? between(180, 600) : between(6, 35), dist, flag ? "flagged" : "accepted", flag ? [flag] : [], null]);
      const last = pRows[pRows.length - 1];
      (last as unknown as { face?: number }).face = flag === "face_mismatch" ? 0.62 + rnd() * 0.1 : 0.25 + rnd() * 0.15;
    }
  }
  for (let i = 0; i < pRows.length; i += 2000) {
    const chunk = pRows.slice(i, i + 2000);
    await q(`INSERT INTO punches (employee_id, at, direction, source, site_id, device_id, latitude, longitude, accuracy_m, distance_m, verdict, flags, device_verify, face_distance)
             SELECT a, b, c, d, e, f, g, h, i, j, k, coalesce(string_to_array(nullif(l, ''), ','), '{}'), m, n
               FROM unnest($1::bigint[], $2::timestamptz[], $3::text[], $4::text[], $5::bigint[], $6::bigint[], $7::float8[], $8::float8[], $9::real[], $10::real[], $11::text[], $12::text[], $13::int[], $14::real[])
                 AS t(a, b, c, d, e, f, g, h, i, j, k, l, m, n)
             ON CONFLICT DO NOTHING`,
      [chunk.map((r) => r[0]), chunk.map((r) => r[1]), chunk.map((r) => r[2]), chunk.map((r) => r[3]), chunk.map((r) => r[4]), chunk.map((r) => r[5]),
        chunk.map((r) => r[6]), chunk.map((r) => r[7]), chunk.map((r) => r[8]), chunk.map((r) => r[9]), chunk.map((r) => r[10]), chunk.map((r) => r[11].join(",")),
        chunk.map((r) => (r[3] === "device" ? r[12] : null)), chunk.map((r) => (r as unknown as { face?: number }).face ?? null)]);
  }
  console.log(`  ${pRows.length} check-ins`);
  await recomputeAttendance(null, from, day0, now);
  // HR has excused a couple of late days, with a reason.
  await q(`UPDATE attendance_days SET waived = true, waive_reason = 'Road closed on the Hurghada road', reviewed_by = $1
            WHERE (employee_id, day) IN (SELECT employee_id, day FROM attendance_days WHERE late_minutes > 0 ORDER BY day LIMIT 3)`, [userIds.hr]);

  // ------------------------------------------------------------ payroll: two months paid, this month open
  const months = [...new Set(daysBetween(from, day0).map((d) => d.slice(0, 7)))];
  const closed = months.slice(0, -1);
  const loanEmp = [opsTeam[2], opsTeam[7]];
  await q("INSERT INTO loans (employee_id, kind, principal_minor, instalment_minor, remaining_minor, first_period, note) VALUES ($1,'advance',300000,100000,300000,$3,'Salary advance'), ($2,'loan',1200000,200000,1200000,$3,'Personal loan')",
    [loanEmp[0].id, loanEmp[1].id, closed[closed.length - 1] ?? months[0]]);
  for (const period of months) {
    await ensurePeriod(period);
    if (period === closed[closed.length - 1]) {
      const bonusTo = emps.filter((e) => e.spec.dept === "SALES");
      for (const e of bonusTo) await q("INSERT INTO payroll_inputs (period, employee_id, kind, amount_minor, description, origin, source_ref) VALUES ($1,$2,'bonus',$3,'Sales target bonus','manual',$4)", [period, e.id, between(10, 40) * 10000, `manual:${period}:${e.id}:bonus`]);
      await q("INSERT INTO payroll_inputs (period, employee_id, kind, amount_minor, description, origin, source_ref) VALUES ($1,$2,'penalty',$3,'Damaged equipment','manual',$4)", [period, opsTeam[9].id, 25000, `manual:${period}:${opsTeam[9].id}:penalty`]);
    }
    await buildInputs(period);
    if (!closed.includes(period)) continue;
    const out = await calculate(period, userIds.hr);
    if (out.errors.length) throw new Error(`payroll ${period}: ${JSON.stringify(out.errors.slice(0, 3))}`);
    await approve(period, userIds.finance);
    await markPaid(period);
    console.log(`  payroll ${period}: ${out.calculated} payslips, paid`);
  }

  // ------------------------------------------------------------ performance
  const mid = Number((await q<{ id: string }>(`INSERT INTO appraisal_cycles (name, name_ar, kind, period_start, period_end, self_due, manager_due, competencies, status)
    VALUES ('2026 Mid-year review', 'مراجعة منتصف العام ٢٠٢٦', 'mid_year', '2026-01-01', '2026-06-30', '2026-07-10', '2026-07-25', $1, 'closed') RETURNING id`, [JSON.stringify(COMPETENCIES)]))[0].id);
  const ann = Number((await q<{ id: string }>(`INSERT INTO appraisal_cycles (name, name_ar, kind, period_start, period_end, self_due, manager_due, competencies, status)
    VALUES ('2026 Annual appraisal', 'التقييم السنوي ٢٠٢٦', 'annual', '2026-01-01', '2026-12-31', $1, $2, $3, 'open') RETURNING id`, [addDays(day0, 11), addDays(day0, 32), JSON.stringify(COMPETENCIES)]))[0].id);
  const KPIS: Record<string, [string, string, number, number][]> = {
    FO: [["Guest satisfaction score", "%", 82, 90], ["Check-in time", "min", 9, 5]], HK: [["Rooms inspected without defects", "%", 85, 95], ["Rooms cleaned per shift", "rooms", 12, 14]],
    FB: [["Food cost", "%", 34, 30], ["Guest complaints", "count", 12, 4]], ENG: [["Work orders closed in 48 h", "%", 70, 90], ["Preventive maintenance done", "%", 60, 95]],
    SEC: [["Incidents reported on time", "%", 80, 100]], SALES: [["Revenue booked", "EGP k", 0, 4500], ["New corporate accounts", "count", 0, 12]],
    HR: [["Time to hire", "days", 45, 30], ["Training hours per employee", "h", 6, 16]], FIN: [["Month-end close", "days", 12, 6]], IT: [["Tickets solved same day", "%", 60, 85]],
    OPS: [["Gross operating profit", "%", 28, 34]], EXEC: [["Revenue growth", "%", 0, 15]],
  };
  const rate = () => Object.fromEntries(COMPETENCIES.map((c) => [c.code, Math.min(5, Math.max(1, between(2, 5) + (chance(0.2) ? -1 : 0)))]));
  for (const e of emps) {
    const objs: { baseline: number; target: number; current: number; direction: "higher" | "lower"; weight: number }[] = [];
    for (const [title, unit, base, target] of KPIS[e.spec.dept] ?? []) {
      const prog = 0.45 + rnd() * 0.65;
      const current = Math.round((base + (target - base) * prog) * 10) / 10;
      const weight = Math.round(100 / (KPIS[e.spec.dept].length + 1));
      objs.push({ baseline: base, target, current, direction: target < base ? "lower" : "higher", weight });
      await q(`INSERT INTO objectives (employee_id, cycle_id, title, unit, direction, baseline, target, current, weight, due_on, status)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'2026-12-31',$10)`, [e.id, ann, title, unit, target < base ? "lower" : "higher", base, target, current, weight, prog >= 1 ? "achieved" : "active"]);
    }
    await q(`INSERT INTO objectives (employee_id, cycle_id, title, unit, baseline, target, current, weight, due_on) VALUES ($1,$2,'Complete mandatory training','%',0,100,$3,$4,'2026-12-31')`,
      [e.id, ann, between(40, 100), Math.round(100 / ((KPIS[e.spec.dept]?.length ?? 0) + 1))]);
    if (e.hire < "2026-06-01") {
      const sr = rate(), mr = rate();
      const cs = competencyScore(COMPETENCIES, mr), os = 55 + rnd() * 40;
      const res = overall(Math.round(os * 100) / 100, cs, 60)!;
      await q(`INSERT INTO appraisals (cycle_id, employee_id, reviewer_id, status, self_ratings, self_comment, self_submitted_at, manager_ratings, manager_comment, objectives_score, competency_score, overall_score, overall_rating, completed_at)
               VALUES ($1,$2,$3,'completed',$4,'I met most of my targets.', '2026-07-08', $5, 'Solid half year. Keep working on the open points.', $6,$7,$8,$9,'2026-07-20')`,
        [mid, e.id, null, JSON.stringify(sr), JSON.stringify(mr), Math.round(os * 100) / 100, cs, res.score, res.rating]);
    }
    const stage = e.id === employeeUserEmp ? "self_review" : pickOne(["self_review", "self_review", "manager_review", "manager_review", "completed"]);
    const sr = stage === "self_review" ? {} : rate();
    let scores: [number | null, number | null, number | null, string | null] = [null, null, null, null];
    let mr = {};
    if (stage === "completed") {
      mr = rate();
      const os = objectivesScore(objs), cs = competencyScore(COMPETENCIES, mr as Record<string, number>);
      const res = overall(os, cs, 60);
      scores = [os, cs, res?.score ?? null, res?.rating ?? null];
    }
    await q(`INSERT INTO appraisals (cycle_id, employee_id, status, self_ratings, self_comment, self_submitted_at, manager_ratings, manager_comment, objectives_score, competency_score, overall_score, overall_rating, completed_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [ann, e.id, stage, JSON.stringify(sr), stage === "self_review" ? "" : "A busy year. I helped train two new colleagues.", stage === "self_review" ? null : now,
        JSON.stringify(mr), stage === "completed" ? "Reliable and well liked by guests." : "", ...scores, stage === "completed" ? now : null]);
  }
  await q("UPDATE appraisals a SET reviewer_id = e.manager_id FROM employees e WHERE e.id = a.employee_id");

  // ------------------------------------------------------------ surveys
  const ENG: Question[] = [
    { id: "q1", type: "scale", text: "I am proud to work for this company", text_ar: "أنا فخور بالعمل في هذه الشركة" },
    { id: "q2", type: "scale", text: "I know what is expected of me at work", text_ar: "أعرف ما هو متوقع مني في العمل" },
    { id: "q3", type: "scale", text: "I have the tools and resources to do my job well", text_ar: "لدي الأدوات والموارد اللازمة لأداء عملي جيداً" },
    { id: "q4", type: "scale", text: "My manager cares about me as a person", text_ar: "مديري يهتم بي كشخص" },
    { id: "q5", type: "scale", text: "I receive recognition for good work", text_ar: "أحصل على التقدير عند أداء عمل جيد" },
    { id: "q6", type: "scale", text: "I see a future for myself here", text_ar: "أرى مستقبلاً لي هنا" },
    { id: "q7", type: "enps", text: "How likely are you to recommend this company as a place to work? (0–10)", text_ar: "ما مدى احتمال أن توصي بهذه الشركة كمكان للعمل؟ (٠–١٠)" },
    { id: "q8", type: "text", text: "What one thing would make this a better place to work?", text_ar: "ما الشيء الواحد الذي يجعل هذا المكان أفضل للعمل؟" },
  ];
  const PULSE: Question[] = [
    { id: "q1", type: "scale", text: "How was your work week?", text_ar: "كيف كان أسبوع عملك؟" },
    { id: "q2", type: "scale", text: "I feel supported by my team", text_ar: "أشعر بدعم فريقي" },
    { id: "q3", type: "text", text: "Anything we should know?", text_ar: "هل هناك ما يجب أن نعرفه؟" },
  ];
  const IDEAS = ["Better staff transport to the site", "More training on the new systems", "Clearer shift schedules one week ahead", "A staff room with air conditioning",
    "Quicker answers to leave requests", "Recognition for the night shift", "Career paths for supervisors", "Fix the staff canteen menu"];
  const s1 = Number((await q<{ id: string }>(`INSERT INTO surveys (title, title_ar, description, kind, anonymous, questions, opens_on, closes_on, status)
    VALUES ('Engagement survey 2026', 'استبيان الارتباط الوظيفي ٢٠٢٦', 'Ten minutes, anonymous. Tell us how working here feels.', 'engagement', true, $1, '2026-11-01', '2026-11-20', 'closed') RETURNING id`, [JSON.stringify(ENG)]))[0].id);
  for (const e of emps.filter(() => chance(0.78))) {
    const tilt = e.site === "OPS" ? -0.4 : 0.3;
    const sc = () => Math.min(5, Math.max(1, Math.round(3.6 + tilt + (rnd() - 0.5) * 2.4)));
    const ans: Record<string, unknown> = { q1: sc(), q2: sc(), q3: sc(), q4: sc(), q5: sc(), q6: sc(), q7: Math.min(10, Math.max(0, Math.round(8.1 + tilt * 1.5 + (rnd() - 0.5) * 4.5))) };
    if (chance(0.5)) ans.q8 = pickOne(IDEAS);
    await q("INSERT INTO survey_participation (survey_id, employee_id, submitted_on) VALUES ($1,$2,'2026-11-10')", [s1, e.id]);
    await q("INSERT INTO survey_responses (survey_id, department_id, answers) VALUES ($1,$2,$3)", [s1, deptId[e.spec.dept], JSON.stringify(ans)]);
  }
  const s2 = Number((await q<{ id: string }>(`INSERT INTO surveys (title, title_ar, description, kind, anonymous, questions, opens_on, closes_on, status)
    VALUES ('December pulse', 'استطلاع ديسمبر السريع', 'Three quick questions.', 'pulse', true, $1, $2, $3, 'open') RETURNING id`, [JSON.stringify(PULSE), addDays(day0, -8), addDays(day0, 10)]))[0].id);
  for (const e of emps.filter((x) => x.id !== employeeUserEmp && chance(0.3))) {
    await q("INSERT INTO survey_participation (survey_id, employee_id, submitted_on) VALUES ($1,$2,$3)", [s2, e.id, day0]);
    await q("INSERT INTO survey_responses (survey_id, department_id, answers) VALUES ($1,$2,$3)", [s2, deptId[e.spec.dept], JSON.stringify({ q1: between(2, 5), q2: between(3, 5) })]);
  }

  // ------------------------------------------------------------ learning
  const COURSES = [
    { code: "SAFE-101", title: "Fire safety and evacuation", ar: "السلامة من الحرائق والإخلاء", cat: "Safety", provider: "In-house", min: 45, mandatory: true, approval: false, cap: null,
      lessons: [["Why fire safety matters", "text", null, "Most workplace fires start in kitchens and electrical rooms. Know the two nearest exits from where you work, and never block a fire door."],
        ["Using an extinguisher: P.A.S.S.", "text", null, "Pull the pin. Aim at the base of the fire. Squeeze the handle. Sweep side to side. If the fire is bigger than a waste bin, leave and raise the alarm."],
        ["Evacuation plan", "file", null, ""]] },
    { code: "PDPL-101", title: "Personal data protection basics", ar: "أساسيات حماية البيانات الشخصية", cat: "Compliance", provider: "In-house", min: 30, mandatory: true, approval: false, cap: null,
      lessons: [["What counts as personal data", "text", null, "Names, phone numbers, ID numbers, photos, locations and health information are personal data. Egypt's Law 151 of 2020 protects them."],
        ["Handling guest and staff data", "text", null, "Collect only what you need, keep it locked, share it only with people who must have it, and report any leak to your manager the same day."]] },
    { code: "SVC-201", title: "Guest service excellence", ar: "التميز في خدمة الضيوف", cat: "Service", provider: "Hospitality Academy", min: 120, mandatory: false, approval: false, cap: 20,
      lessons: [["First impressions", "text", null, "Greet within 10 seconds, smile, use the guest's name."], ["Handling complaints: LEARN", "text", null, "Listen, Empathise, Apologise, Resolve, Notify."],
        ["Further reading", "link", "https://en.wikipedia.org/wiki/Customer_service", ""]] },
    { code: "XL-101", title: "Excel for beginners", ar: "إكسل للمبتدئين", cat: "Digital skills", provider: "Online", min: 180, mandatory: false, approval: true, cap: 10,
      lessons: [["Get started with Excel", "link", "https://support.microsoft.com/en-us/excel", ""], ["Practice: build a simple roster", "text", null, "Make a table of names and days, then use COUNTIF to count shifts per person."]] },
    { code: "LEAD-301", title: "Leading a shift team", ar: "قيادة فريق الوردية", cat: "Leadership", provider: "In-house", min: 240, mandatory: false, approval: true, cap: 8,
      lessons: [["Briefing your team", "text", null, "Five minutes before every shift: what happened last shift, today's priorities, who does what, one safety point."], ["Giving feedback", "text", null, "Say what you saw, why it matters, and what you want next time. Praise in public, correct in private."]] },
  ] as const;
  for (const c of COURSES) {
    const cid = Number((await q<{ id: string }>(`INSERT INTO courses (code, title, title_ar, description, category, provider, duration_minutes, mandatory, needs_approval, capacity, published)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true) RETURNING id`, [c.code, c.title, c.ar, `${c.title}: a short practical course for our team.`, c.cat, c.provider, c.min, c.mandatory, c.approval, c.cap]))[0].id);
    const lessonIds: number[] = [];
    let seq = 1;
    for (const [title, kind, url, body] of c.lessons) {
      const fileId = kind === "file" ? await storePdf(title, "public", null) : null;
      lessonIds.push(Number((await q<{ id: string }>("INSERT INTO course_lessons (course_id, seq, title, kind, url, body, file_id, minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [cid, seq++, title, kind, url, body, fileId, Math.round(c.min / c.lessons.length)]))[0].id));
    }
    const takers = c.mandatory ? emps : emps.filter(() => chance(c.cap ? 0.15 : 0.3));
    for (const e of takers) {
      if (e.id === employeeUserEmp && c.code === "PDPL-101") { await q("INSERT INTO enrollments (course_id, employee_id, status) VALUES ($1,$2,'registered')", [cid, e.id]); continue; }
      const done = between(0, lessonIds.length);
      const status = c.approval && chance(0.3) ? "requested" : done === lessonIds.length ? "completed" : done > 0 ? "in_progress" : "registered";
      await q("INSERT INTO enrollments (course_id, employee_id, status, lessons_done, completed_at) VALUES ($1,$2,$3,$4,$5)",
        [cid, e.id, status, status === "requested" ? [] : lessonIds.slice(0, done), status === "completed" ? addDays(day0, -between(1, 50)) : null]);
    }
  }

  // ------------------------------------------------------------ policies
  const POLICIES = [
    ["POL-CONDUCT", "Code of conduct", "مدونة السلوك", "policy", 2, "How we treat guests, colleagues and company property.",
      "1. Treat every guest and colleague with respect.\n2. No harassment of any kind. Report it to HR; reports are confidential.\n3. No gifts above EGP 500 from suppliers.\n4. Use company property for work only.\n5. Breaches are handled under the disciplinary procedure and Labour Law 14 of 2025.", true],
    ["POL-ATT", "Attendance and punctuality", "الحضور والانصراف", "policy", 1, "Clocking in and out, lateness, absence.",
      "Clock in on the device or the staff app at the start and end of each shift. There are 10 minutes of grace; after that, lateness counts from the start of the shift. Absence without notice for 10 days in a row, or 20 days in a year, may end employment as the law allows.", true],
    ["POL-LEAVE", "Leave policy", "سياسة الإجازات", "policy", 1, "Annual, sick, emergency and other leave.",
      "Annual leave: 15 days in the first year, 21 days after one year, 30 days after 10 years or from age 50, 45 days for colleagues with a disability. Emergency leave: up to 7 days a year, taken from annual leave. Sick leave needs a medical note.", true],
    ["POL-PRIV", "Privacy notice for staff", "إشعار الخصوصية للموظفين", "regulation", 1, "What personal data we keep, why, and for how long.",
      "We keep your personal and employment data to run payroll, attendance and the law's requirements. Check-in photos and exact locations are deleted after 90 days. Face recognition is optional and needs your written consent; you can withdraw it at any time.", true],
    ["PRO-HSE", "Health and safety procedure", "إجراءات الصحة والسلامة", "procedure", 3, "Reporting hazards and accidents.", "Report any hazard to your supervisor at once. Every accident is recorded the same day on the incident form.", true],
    ["FRM-EXP", "Expense claim form", "نموذج المطالبة بالمصروفات", "form", 1, "Fill in, attach receipts, give to Finance.", "", false],
    ["HB-STAFF", "Employee handbook", "دليل الموظف", "handbook", 4, "Everything a new colleague needs to know.", "", true],
  ] as const;
  for (const [code, title, ar, cat, ver, summary, body, ack] of POLICIES) {
    const fileId = cat === "form" || cat === "handbook" ? await storePdf(title, "public", null) : null;
    const pid = Number((await q<{ id: string }>(`INSERT INTO policies (code, title, title_ar, category, version, summary, body, file_id, effective_on, requires_ack, published)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'2026-01-01',$9,true) RETURNING id`, [code, title, ar, cat, ver, summary, body, fileId, ack]))[0].id);
    if (ack) for (const e of emps) if (e.id !== employeeUserEmp && chance(code === "POL-PRIV" ? 0.55 : 0.85))
      await q("INSERT INTO policy_acks (policy_id, version, employee_id, acked_at) VALUES ($1,$2,$3,$4)", [pid, ver, e.id, addDays(day0, -between(1, 200))]);
  }

  // ------------------------------------------------------------ documents
  const DOCS = [["photo", 0.97, false], ["national_id", 0.99, true], ["birth_certificate", 0.97, false], ["qualification", 0.97, false], ["criminal_record", 0.95, true],
    ["military_status", 0.96, false], ["insurance_print", 0.95, false], ["signed_contract", 0.95, false], ["medical", 0.5, true]] as const;
  for (const e of emps) for (const [type, p, expires] of DOCS) {
    if (type === "military_status" && e.gender === "female") continue;
    if (!chance(e.hire > "2026-08-01" ? p - 0.4 : p)) continue;
    const fileId = type === "photo" ? await storePhoto(e.id, e.code) : await storePdf(`${e.code} ${type}`, "employee", e.id);
    if (type === "photo") await q("UPDATE employees SET photo_file_id = $2 WHERE id = $1", [e.id, fileId]);
    const exp = expires ? (chance(0.08) ? addDays(day0, between(-20, 25)) : addDays(day0, between(120, 1500))) : null;
    await q("INSERT INTO employee_documents (employee_id, doc_type, file_id, expires_on, verified_by, verified_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [e.id, type, fileId, exp, chance(0.85) ? userIds.hr : null, chance(0.85) ? now : null]);
  }

  // ------------------------------------------------------------ HR requests
  const reqs: [number, string, string, string, string, string | null][] = [
    [employeeUserEmp, "salary_certificate", "Salary certificate for the embassy", "Needed for a Schengen visa application.", "done", "Ready. You can print it from the letter link."],
    [employeeUserEmp, "data_update", "New mobile number", "My new number is 01012345678.", "open", null],
    [opsTeam[1].id, "salary_advance", "Salary advance", "School fees for my children.", "in_progress", "Approved by HR, waiting for Finance."],
    [opsTeam[4].id, "experience_letter", "Experience letter", "", "open", null],
    [opsTeam[6].id, "equipment", "New uniform", "My uniform is torn. Size L.", "done", "Collect from housekeeping store on Sunday."],
    [emps.find((e) => e.spec.dept === "SALES" && !e.head)!.id, "employment_letter", "Employment letter for the bank", "For a car loan at CIB.", "open", null],
    [opsTeam[8].id, "complaint", "Night shift transport", "The bus after the night shift is often 30 minutes late.", "in_progress", "Raised with the transport company."],
    [opsTeam[11].id, "other", "Change of rest day", "Can my weekly rest be Saturday instead of Friday?", "rejected", "Not possible this season; we will review in March."],
  ];
  for (const [emp, kind, subject, details, status, response] of reqs)
    await q(`INSERT INTO hr_requests (employee_id, kind, subject, details, amount_minor, status, response, created_at, closed_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7, now() - ($8 || ' days')::interval, CASE WHEN $6 IN ('done','rejected') THEN now() ELSE NULL END)`,
      [emp, kind, subject, details, kind === "salary_advance" ? 500000 : null, status, response ?? "", String(between(1, 9))]);

  console.log("Done.");
  console.log(`Sign in with any of these, password ${PASSWORD}:`);
  for (const e of ["admin@demo.local", "ceo@demo.local", "hr@demo.local", "finance@demo.local", "ops.manager@demo.local", "employee@demo.local"]) console.log(`  ${e}`);
  await (globalThis as { __hrPool?: { end(): Promise<void> } }).__hrPool?.end();
}

main().catch(async (e) => { console.error(e); await (globalThis as { __hrPool?: { end(): Promise<void> } }).__hrPool?.end(); process.exit(1); });
