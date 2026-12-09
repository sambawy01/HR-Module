/**
 * Who may do what. Managers act on their own team: everyone whose manager chain
 * leads up to them. The UI shows only what the server would allow.
 */
export const ROLES = ["admin", "executive", "hr", "manager", "finance", "employee"] as const;
export type Role = (typeof ROLES)[number];

export type Capability =
  | "people.view_all" // see every employee
  | "people.edit" // create and edit employees, contracts, documents
  | "team.view" // see their own team
  | "attendance.review" // review punches and waive (own team for managers)
  | "leave.approve" // approve leave (own team for managers)
  | "payroll.run" // calculate payroll
  | "payroll.approve" // approve a calculated run (a different person)
  | "payroll.view" // see everyone's pay
  | "requests.handle" // work on HR requests
  | "performance.manage" // run appraisal cycles, set objectives for anyone
  | "performance.team" // review own team, set their objectives
  | "surveys.manage"
  | "learning.manage"
  | "policies.manage"
  | "settings.manage" // sites, rules, devices, users
  | "dashboard.executive"; // company-wide figures

const CAN: Record<Role, readonly Capability[]> = {
  admin: [
    "people.view_all", "people.edit", "team.view", "attendance.review", "leave.approve", "payroll.run", "payroll.approve",
    "payroll.view", "requests.handle", "performance.manage", "performance.team", "surveys.manage", "learning.manage",
    "policies.manage", "settings.manage", "dashboard.executive",
  ],
  executive: ["people.view_all", "team.view", "performance.team", "payroll.view", "payroll.approve", "dashboard.executive", "leave.approve"],
  hr: [
    "people.view_all", "people.edit", "team.view", "attendance.review", "leave.approve", "payroll.run", "requests.handle",
    "performance.manage", "performance.team", "surveys.manage", "learning.manage", "policies.manage", "dashboard.executive",
  ],
  manager: ["team.view", "attendance.review", "leave.approve", "performance.team"],
  finance: ["people.view_all", "payroll.run", "payroll.approve", "payroll.view", "requests.handle"],
  employee: [],
};

export function can(role: Role, cap: Capability): boolean {
  return CAN[role]?.includes(cap) ?? false;
}

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}
