# HR System: Infrastructure Requirements

This document lists what is needed to run the HR system for about 50 employees, with room to grow to about 300.

There are two ways to run it, and the client can pick either:

1. **On the client's own server (on-premises).** Everything runs on one machine on the client's network.
2. **In the cloud.** We host it on managed services, and the client needs no server.

Both run the same software, so the client can move from one to the other later. Moving means exporting the database and importing it on the other side.

---

## 1. What the system is made of

| Part | What it does |
|---|---|
| Web application | The HR screens, the staff app (clock in and out from a phone), and the connection point for attendance devices. Built with Next.js on Node.js 22. |
| Database | PostgreSQL 16. Holds all records, **including uploaded files** such as documents, payslips, photos and course material. Backing up the database therefore backs up everything. |
| Daily job | Runs once a night. It recalculates attendance, adds monthly leave, and deletes old selfies and exact locations once their keeping period ends. |
| HTTPS front (on-premises only) | Caddy. It gets and renews a free security certificate automatically, so the site opens over HTTPS (the padlock in the browser). |

Face matching runs **in the employee's phone browser**. The server receives only a set of 128 numbers that describe the face, never a face video. The server therefore needs no graphics card (GPU) and no special AI hardware.

---

## 2. Option A: the client's own server

### 2.1 Server specification

| Item | Minimum (up to 50 staff) | Recommended (up to 300 staff, 5 years of records) |
|---|---|---|
| CPU (processor) | 2 vCPU (virtual cores) | **4 vCPU** |
| RAM (memory) | 4 GB | **8 GB** |
| Storage | 60 GB SSD | **100–200 GB SSD** |
| Operating system | Ubuntu Server 24.04 LTS, 64-bit | **Ubuntu Server 24.04 LTS, 64-bit** |
| Software | Docker Engine 27 or later, with Docker Compose | Same |

Notes:

- **SSD (solid-state disk) is required.** A spinning hard disk makes the database slow.
- **LTS** means "long-term support": Ubuntu sends security updates for it until 2029, and longer with extended support. Red Hat Enterprise Linux 9, Rocky Linux 9 or Debian 12 also work, as long as Docker runs on them.
- A virtual machine is fine, for example on VMware, Hyper-V or Proxmox. A dedicated physical server is not needed.
- **Windows Server** can run the system only through Docker Desktop or WSL2 (Windows Subsystem for Linux). We advise against it for a production server.

**How the storage estimate works.** For 50 staff, the database grows by about 3–6 GB a year. Most of that is uploaded documents and clock-in selfies. Selfies are deleted automatically after the keeping period set in the system. The rest of the disk is for the operating system, Docker images, and local backup copies.

### 2.2 Network

| Need | Detail |
|---|---|
| Domain name | A name such as `hr.company.com` that points to the server's public IP address. It is needed for HTTPS. |
| Open ports | **443** (HTTPS) and **80** (used only to obtain the certificate) from the internet, so staff can clock in from their phones off-site. |
| Internal only (optional) | If staff will clock in only on the company Wi-Fi, the system can stay internal. HTTPS is still required, because phones allow camera and location access only over HTTPS. That needs a certificate from the company's own certificate authority or another internal one. |
| Outgoing internet | Needed for security updates and certificate renewal. It is also needed for the link to USALI-12 (the HMC-OS finance system), if that is turned on. |
| Bandwidth | Light. About 50 staff clocking in twice a day uses well under 1 GB a month. |

### 2.3 Attendance devices (optional)

The system accepts punches from **ZKTeco** fingerprint and face devices that support **ADMS** (ZKTeco's "push" mode, where the device sends punches to a server by itself). Most current ZKTeco models support it, such as the SpeedFace, ProFace X and MB series.

- On each device, set the server address shown under **Settings → Devices**.
- The device must be able to reach the server. On-site, it uses the local network on the app port (3000 by default). For other sites, it uses the public address.
- Many devices send ADMS over plain HTTP only. For devices at other sites, use a VPN (virtual private network) between the sites, or a device model that supports HTTPS.
- Each device is registered in the system by its serial number. Punches from unknown devices are refused.

### 2.4 Backups

Because files are stored in the database, **one database backup covers everything**.

| What | How often | Keep |
|---|---|---|
| Full database dump (`pg_dump`) | Every night | 14 nightly, 8 weekly, 12 monthly |
| Off-site copy of the dumps | Every night | Another building, or encrypted cloud storage |
| Restore test | Every 3 months | Restore to a test machine and open the system |

A 50-person company's dump is a few GB and takes minutes. The README file in the code has the exact backup and restore commands.

### 2.5 What the client's IT team provides

- The server or virtual machine above, with Ubuntu and Docker installed.
- The domain name, and the DNS record pointing to the server.
- Firewall rules for ports 80 and 443.
- The off-site backup destination.
- A named contact for operating-system updates.

We provide:

- The software as a Docker image.
- Installation and first set-up.
- Loading of employee data.
- Training.

### 2.6 Security points

- Passwords are stored with **scrypt**, a slow one-way hash. They cannot be read back, even by us.
- Sign-in sessions use signed, HTTP-only cookies.
- Each role sees only what it needs: admin, executive, HR, manager, finance and employee.
- Every change is written to an audit log, with who made it and when.
- Biometric use requires the employee's recorded consent, as the Egyptian Personal Data Protection Law (Law 151 of 2020) requires.
- Selfies and exact locations are deleted automatically after the keeping period.

---

## 3. Option B: cloud

| Part | Service | Region |
|---|---|---|
| Web application and daily job | Vercel | Frankfurt (`fra1`) |
| Database | Supabase (managed PostgreSQL 16) | Frankfurt (`eu-central-1`) |

- **No server to manage.** Updates, certificates and scaling are handled by the services.
- **Backups.** Supabase takes daily backups. Point-in-time restore is available as an add-on.
- **Upload limit.** On Vercel, single uploads are limited to **4 MB** (`MAX_UPLOAD_MB=4`). On the client's own server, the limit is 10 MB.
- **Data location.** Data is stored in the European Union (Frankfurt), not in Egypt. If company policy or a regulator requires data to stay in Egypt, choose Option A.
- **Attendance devices.** The devices must reach the cloud address over the internet, and most ZKTeco devices then need HTTPS support (see 2.3).

---

## 4. Staff phones and browsers

| Who | Needs |
|---|---|
| Staff (clock in) | A smartphone with a camera and GPS. Android 10 or later with Chrome, or iOS 16 or later with Safari. The site can be added to the home screen like an app; nothing is installed from an app store. |
| HR, managers, finance | Any current browser: Chrome, Edge, Safari or Firefox. |
| Languages | English and Arabic, with full right-to-left layout. Each user picks their language. |

---

## 5. Choosing between the options

| Question | Points to |
|---|---|
| Must data stay inside Egypt, or inside the company? | Option A |
| Is there an IT team to look after a server and backups? | Option A |
| Do you want nothing to maintain? | Option B |
| Do you use ZKTeco devices on several sites without a VPN? | Option B with HTTPS-capable devices, or Option A with a VPN |
