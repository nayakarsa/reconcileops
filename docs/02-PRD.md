## 1. Product Thesis & Overview

**ReconcileOps** membantu tim finance memastikan uang yang diterima sesuai faktur (**AR**), tagihan vendor sesuai barang yang benar-benar diterima (**AP**), pencairan gateway sesuai transaksi toko dan mutasi bank (**PG**), serta penagihan sesuai kontrak efektif (**CR**).

Produk bekerja di atas data yang sudah dimiliki perusahaan (*read-only* terhadap sistem sumber) melalui dua jalur onboarding yang berbagi satu pipeline validasi dan deduplikasi:

- **Track A (Upload-First / SME):** Upload manual CSV/XLSX (dengan preset template bank/ERP lokal) serta PDF/gambar invoice, surat jalan, bukti transfer, dan kontrak yang diekstrak AI menjadi draft terverifikasi.
- **Track B (API-First / Mid-Enterprise):** *Connect once, submit continuously* — sistem pelanggan mengirim canonical JSON via Open API terotorisasi dan menerima hasil/event via Read API dan signed webhooks.

> [!GOLD] North Star Metric
>
> Jumlah kasus selisih yang diselesaikan dengan bukti terverifikasi dan approval independen per periode, disertai 100% *audit & ledger integrity*. Guardrail: dilarang menaikkan jumlah kasus terselesaikan dengan menurunkan akurasi atau menutup kasus tanpa bukti.

## 2. MoSCoW Scope & Phased Rollout Strategy

### 2.1 Prioritas Fitur (MoSCoW)

| Prioritas | Modul | Scope |
|---|---|---|
| **Must (Core)** | Workspace & RBAC | Multi-tenant, isolasi `SANDBOX`/`PRODUCTION`, role Admin, Analyst, Reviewer, Viewer, Developer; audit akses |
| **Must (Core)** | Ingestion Pipeline | Pipeline validasi, normalisasi, dan dedup tunggal; upload CSV/XLSX (template lokal) + PDF/foto draft extraction dengan bukti halaman |
| **Must (Core)** | Exception Workbench | Antrian kasus terpusat, PIC, kategori, bukti, komentar, proposal adjustment/reversal, approval independen |
| **Must (Core)** | Audit & Reporting | Immutable audit trail, metrik terpisah per domain (AR/AP/PG/CR), ekspor CSV aman dari formula injection |
| **Must (Wedge 1)** | Primary Pilot Domain | Pilih **1 wedge utama** berdasarkan hasil Sprint 0 (kandidat kuat: **AR Bank + PPh 23** atau **AP 3-Way Matching + AI Extraction**). Domain lain aktif bertahap via feature flag. |
| **Must (Track B)** | Open API & Webhooks | Developer Portal, sandbox, scoped API keys, canonical JSON push API, Result Read API, signed HTTPS webhooks, continuous incremental run |
| **Should (Phase 2)** | Expansion Domains | Aktivasi domain berikutnya (AP/PG/CR sesuai urutan pilot), *suggested deduction* (PPh 23 2% / biaya admin bank), deteksi jadwal kontrak tetap |
| **Could (Phase 3)** | Native Pull Connectors | Koneksi pull langsung ke ERP/accounting/bank/gateway spesifik (misal Accurate, Jurnal, Paper.id, Midtrans) setelah izin & demand terbukti |
| **Won't (MVP)** | Financial Services & ERP | Tidak menyimpan/mentransfer uang, bukan payment gateway/lending, bukan general ledger/tax engine/e-Faktur, tidak auto-post jurnal, tidak auto-settle selisih, tidak multi-currency/FX, tidak refund/chargeback kompleks |

### 2.2 Timeline Delivery Realistis

Estimasi disesuaikan dengan pendekatan **Wedge-First** (2 engineer + part-time finance reviewer; jika dikerjakan solo, kalikan ~1,8–2x):

| Fase | Sprint (Mingguan) | Deliverable yang Dapat Didemokan | Gate |
|---|---|---|---|
| **Discovery** | Sprint 0 (2–3 mgg) | 15 interview finance, izin data, *concierge audit* sampel 100–300 invoice/PO/mutasi, pilih 1 Wedge + Track | **G0:** Problem, data, & 2 calon pilot berbayar |
| **Phase 1: Core + Wedge 1 (Upload-First)** | Sprint 1–2 | Workspace, RBAC, isolasi tenant/sandbox, DB schema, `tenant_policies`, ingestion CSV/XLSX + preset lokal | Isolasi tenant & dedup lulus |
| **Phase 1 (lanjutan)** | Sprint 3–4 | AI Multimodal/PDF extraction (draft + page/quote locator) & human review UI | Tidak ada auto-approve; prompt-injection test lulus |
| **Phase 1 (lanjutan)** | Sprint 5–6 | Deterministic matching engine untuk **Wedge 1** (AR+PPh23 atau AP 3-Way) + Approval transaction service | 100% financial invariant & concurrency test lulus |
| **Phase 1 (lanjutan)** | Sprint 7–8 | Exception workbench, immutable audit trail, reporting terpisah, CSV export, UAT pilot Wedge 1 | **G1-Wedge:** Live pilot Track A |
| **Phase 2: API-First & Expansion** | Sprint 9–11 | Developer Portal, Sandbox, scoped API keys, Push Batch API (strict/quarantine), Result API, Signed Webhooks, incremental outbox | Sandbox isolation, replay, anti-SSRF webhook lulus |
| **Phase 2 (lanjutan)** | Sprint 12–14 | Aktivasi domain berikutnya (AP / PG / CR) via feature flags + UAT acceptance fixtures | **G1-Full / G2:** Evaluasi ROI pilot berbayar |

## 3. Personas & Prinsip UX

- **Finance Analyst:** Ingin langsung tahu transaksi mana yang cocok, mana yang selisih, dan bukti pendukungnya tanpa VLOOKUP manual.
- **Finance Reviewer:** Ingin mengesahkan alokasi/adjustment/hold release dengan cepat namun aman, tanpa AI menutup saldo sepihak.
- **Contract / Operations Owner:** Ingin mengoreksi hasil baca AI atas kontrak atau surat jalan/retur dan mengunci versi efektifnya.
- **Owner / CFO:** Ingin melihat kas diterima, outstanding, AP held/eligible, PG in-transit, dan temuan kontrak secara terpisah.
- **Developer / Integration Owner (Track B):** Ingin menguji integrasi di sandbox, memantau kesehatan sync, dan menerima webhook aman tanpa menyentuh approval finansial.
- **Auditor / Viewer:** Akses read-only penuh ke bukti, versi rule/model, dan riwayat keputusan.

> [!TIP] Prinsip Pengalaman Pengguna
>
> Tampilkan nominal rupiah dengan pemisah ribuan Indonesia (`Rp50.000.000`), simpan timestamp UTC namun tampilkan `Asia/Jakarta`, sediakan bukti satu klik di samping rekomendasi, dan jangan mengandalkan warna saja untuk status (WCAG-oriented). Label "high tier" berarti tingkat bukti deterministik, bukan probabilitas AI.

## 4. Reference Acceptance Cases (Data Sintetis)

1. **Kasus AR + CR:** `INV-001` Rp50jt (kontrak Rp50jt), `INV-002` Rp30jt (kontrak Rp32jt), `INV-003` Rp20jt (kontrak Rp20jt). Transfer `T-001` Rp78jt menyebut `INV-001` & `INV-002` tanpa bukti potongan Rp2jt. Kandidat: Rp50jt + Rp28jt → setelah approval, `INV-001` `SETTLED`, `INV-002` `PARTIAL` (outstanding Rp2jt), `INV-003` `OPEN` Rp20jt. CR memunculkan temuan *possible underbilling* `INV-002` Rp2jt (bukan AR otomatis). Jika bukti potongan sah (misal PPh 23) disetujui kemudian, buat *non-cash adjustment* Rp2jt tanpa mengubah nilai *cash received*.
2. **Kasus AP Short Shipment:** PO 50 dus × Rp200.000 = Rp10.000.000. 5 dus rusak diretur → revisi surat jalan disahkan menjadi 45 dus (`eligible = Rp9.000.000`). Vendor menagih Rp10.000.000 → `HOLD` (*excess billed* Rp1.000.000). Setelah vendor mengirim invoice revisi Rp9.000.000 yang di-link `supersedes` invoice lama dan disetujui Reviewer → status `ELIGIBLE` (bukan transfer otomatis; dokumen asli tetap tersimpan).
3. **Kasus PG Settlement:** 2 transaksi toko Rp600.000 + Rp400.000 = Rp1.000.000 gross; settlement report fee Rp15.000 + Rp10.000 = Rp25.000 → net Rp975.000; kredit bank Rp975.000 → `MATCHED` setelah review. Jika kredit bank Rp965.000 → residual Rp10.000 masuk exception (`PG_NET_VARIANCE`). Kredit bank settlement melunasi *settlement clearing*, tidak boleh dipakai sebagai alokasi AR kedua.

## 5. Information Architecture & Functional Journeys

### 5.1 Navigasi Utama

Overview · Imports & Data Sources · Invoices (Sales/Purchase) · Receipts · Reconciliation (AR / AP / PG) · Contracts & Checks · Exceptions · Reports & Audit · Developer Portal (Track B) · Settings (Users, Roles, `tenant_policies`, Feature Flags).

### 5.2 Ringkasan Functional Journeys (P-01 s.d. P-18)

- **P-01 Workspace & Onboarding (B-01):** Buat workspace (`PRODUCTION` & optional `SANDBOX` terpisah), undang user, assign role. Pencabutan akses langsung memblokir aksi berikutnya. Self-approval dilarang meski user memiliki multi-role.
- **P-02 Manual Import Invoices (B-02, B-16, B-19):** Upload CSV/XLSX (preset template lokal) atau PDF/foto invoice → AI ekstrak draft + bukti halaman → user validasi/koreksi sebelum commit. Integer IDR, tanpa tebak pemisah desimal/ribuan. Duplikat ID identik tidak membuat baris baru; perubahan payload pada record approved masuk *correction queue*.
- **P-03 Import Bank Receipts (B-02):** Upload mutasi bank (preset BCA/Mandiri/BRI/generik), petakan account alias, tanggal, nominal, credit/debit, narasi, payer. Debit/negatif dikarantina pada MVP. Dedup via verified external ID; tanpa ID gunakan fingerprint kandidat untuk review manual.
- **P-04 AR Match Candidate Engine (B-03):** Mencocokkan receipt ke open invoices secara deterministik (exact ref, unique customer+amount, bounded multi-invoice subset, explicit partial). Mendukung *suggested non-cash deduction* (indikasi PPh 23 2% atau biaya admin bank) sebagai kandidat yang wajib bukti & approval.
- **P-05 Approve Allocation & Reversals (B-03, B-07):** Analyst submit proposal dengan `expected_version`; Reviewer independen approve/reject secara atomik di DB. Pembatalan menggunakan *compensating reversal* tertaut, bukan delete.
- **P-06 Exception Workbench (B-04, B-07, B-14):** Inbox terpusat lintas domain (import, AR, AP, PG, CR). Assign PIC, komentar, lampirkan bukti, ajukan resolution/adjustment non-kas, approve/reject. Resolusi *follow-up-only* tetap menjaga outstanding terlihat; kasus dapat dibuka kembali (*reopen*) jika ada revisi baru.
- **P-07 Contract Upload & AI Extraction (B-05, B-19):** Upload PDF kontrak digital (atau scan/foto dengan flag review/OCR) → malware scan → simpan hash & teks per halaman → AI ekstrak fixed fee/unit price, diskon eksplisit, termin, periode efektif + kutipan halaman. Instruksi *prompt injection* di dokumen diperlakukan sebagai data mentah.
- **P-08 Term & Version Approval (B-05):** Reviewer memverifikasi kutipan halaman & field hasil ekstraksi. Mencegah periode efektif yang tumpang tindih pada scope yang sama. Versi approved bersifat immutable; addendum membuat versi baru.
- **P-09 Contract Reconciliation (B-06):** Bandingkan invoice line terhadap approved terms efektif berdasarkan `service_date` dan tax basis yang sama. Output: `COMPLIANT`, `MISMATCH`, `INSUFFICIENT_EVIDENCE`, atau `UNSUPPORTED`.
- **P-10 Overview & Reporting (B-08, B-13):** Laporan *as-of date* yang memisahkan total AR, AP (eligible vs held/excess), PG (gross, fee, net, in-transit, residual), dan unverified CR findings. Ekspor CSV dengan sanitasi formula injection.
- **P-11 Audit & Source Navigation (B-08):** Timeline immutable untuk semua write, approval, reversal, run, dan export; menampilkan aktor, waktu, alasan, rule/model version, dan link bukti asli.
- **P-12 Pilot Measurement (B-09):** Catat durasi review, jumlah kandidat diterima/ditolak, dan ground-truth labeling dari Reviewer tanpa mencatat konten dokumen rahasia di telemetry.
- **P-13 AP Three-Way Matching (B-11, B-14, B-19):** Import/ekstrak PO, accepted goods receipt (GR + retur), dan purchase invoice. Hitung kumulatif `available_qty = min(ordered, accepted_net) - previously_approved_billed_qty`. Kelebihan qty/harga → `HOLD`; pelepasan hold melalui revisi invoice (`supersedes`) dan approval Reviewer.
- **P-14 PG Settlement Reconciliation (B-12, B-13):** Stage 1: Store Tx ↔ Settlement Item (by payment ID & gross). Stage 2: Agregasi batch (`gross - fee ± approved_adj = net`). Stage 3: Batch Net ↔ Unique Bank Credit. Memisahkan event pembayaran customer dan pencairan settlement.
- **P-15 Developer Portal & Onboarding (B-15):** Role `Developer` kelola app, sandbox, scopes, rotasi/revoke API key (secret ditampilkan sekali). Aktivasi production wajib approval Admin. Developer tidak dapat menyetujui transaksi finansial.
- **P-16 Public API Ingestion & Hybrid Parity (B-16):** Push canonical JSON batch → `202 Accepted` + `batch_id` (polling status). Mendukung policy `STRICT` (all-or-nothing) atau `QUARANTINE_INVALID` (commit baris valid, isolasi baris error agar ERP sync tidak macet). Dedup lintas API & manual menggunakan identitas sumber yang sama.
- **P-17 Result Read API & Signed Webhooks (B-17):** Scoped Read API membedakan status `PROPOSED` vs `APPROVED`. Webhook HTTPS mengirim metadata minimal bertanda tangan HMAC-SHA256; mendukung retry exponential backoff, dead-letter, dan manual redrive.
- **P-18 Continuous Reconciliation & Integration Health (B-18):** Setiap batch committed memicu *incremental reconciliation* via transactional outbox untuk record terdampak saja. Dashboard menampilkan freshness data, error rate, lag, dan status webhook.

### 5.3 Label Status & State

- **Invoice Balance:** `OPEN`, `PARTIAL`, `SETTLED` (wajib tampilkan breakdown kas vs non-kas).
- **Proposal / Candidate:** `PROPOSED_DRAFT`, `SUBMITTED`, `APPROVED`, `REJECTED`, `STALE`.
- **Contract Version:** `UPLOADED`, `EXTRACTING`, `REVIEW_REQUIRED`, `APPROVED`, `REJECTED`, `FAILED`.
- **CR Finding:** `COMPLIANT`, `MISMATCH`, `INSUFFICIENT_EVIDENCE`, `UNSUPPORTED`.
- **AP Eligibility:** `HOLD`, `INSUFFICIENT_EVIDENCE`, `UNSUPPORTED`, `ELIGIBLE`.
- **Exception Case:** `OPEN`, `IN_REVIEW`, `RESOLUTION_SUBMITTED`, `RESOLVED`, `REOPENED`.

## 6. KPI Pilot & Release Gates

| KPI | Target Pilot (Hipotesis) | Cara Ukur |
|---|---|---|
| Match precision (high tier) | ≥95% | Correct proposed allocations / reviewed high-tier candidates (gold label Reviewer) |
| Match coverage | ≥60% | Eligible payment cases dengan kandidat benar / total eligible cases |
| False auto-close | 0 | Wajib 100% melalui Reviewer approval |
| AI Extraction accuracy | ≥90% field wajib | Field-level accuracy pada dokumen eligible (missing/unsupported dipisah) |
| CR finding precision | ≥90% | Validated findings / reviewed findings |
| Review efficiency | ≥30% penurunan median waktu | Baseline vs pilot pada jenis kasus setara |
| Data & security integrity | 100% | Conservation checks, RBAC, tenant/sandbox isolation automated tests |
| API & Webhook (Track B) | ≥95% valid batch accepted; ≥99% webhook delivered | 0 duplicate financial effects; receiver down dilaporkan terpisah |

## 7. Arsitektur Teknis & Tech Stack

### 7.1 Keputusan Arsitektur

Mulai dengan **Modular Monolith + Async Worker terpisah** (bukan microservices). Satu codebase dengan batas modul yang tegas, satu database relational authoritative (PostgreSQL), dan transactional outbox ke job queue.

- **Backend Opsi 1 (Rekomendasi):** **Java 17+ / Spring Boot** (native `BigDecimal`/`long`, strict typing, transactional row-locking matang, minim risiko bug presisi angka) + **PostgreSQL** + **Redis / RabbitMQ**.
- **Backend Opsi 2 (Alternatif):** **TypeScript / NestJS** + **PostgreSQL** + **Redis (BullMQ)**. Dilarang memakai JS `Number` untuk uang; wajib `bigint` / decimal string di seluruh boundary JSON & DB.
- **Frontend:** React / Next.js + TypeScript + Tailwind CSS, desktop-first workbench dengan side-by-side PDF/image viewer.
- **Object Storage:** Private S3-compatible bucket (signed upload/download URL pendek, malware scan, SHA-256 hash).
- **AI Adapter:** Provider-agnostic structured-output adapter (LLM teks & VLM multimodal) dengan validasi JSON Schema ketat; AI tidak memiliki akses tulis ke ledger finansial.

### 7.2 Level 0 — High-Level End-to-End Business Flow

```mermaid
flowchart LR
  subgraph IN["1. Data & Document Intake"]
    TA["Track A: SME Upload\nCSV / XLSX / PDF / Foto"]
    TB["Track B: ERP / POS\nPublic Push Open API"]
  end

  subgraph PIPE["2. Shared Ingestion & AI Draft"]
    VAL["Validation, Normalization\n& Cross-Channel Dedup"]
    AI["AI Multimodal Extraction\nDraft + Page/Quote Evidence"]
  end

  subgraph ENG["3. Deterministic Engines"]
    AR["AR: Invoice vs Bank\n+ PPh 23 / Admin Fee"]
    AP["AP: PO vs GR vs Vendor Inv\n3-Way Matching"]
    PG["PG: Store vs Settlement\nvs Bank Credit"]
    CR["CR: Contract Terms\nvs Invoice Line"]
  end

  subgraph CTRL["4. Human-in-the-Loop Control"]
    EXC["Exception Workbench\nPIC, Evidence, Resolution"]
    APP["Independent Reviewer\nApproval & Reversal"]
  end

  subgraph OUT["5. Output & Audit"]
    REP["Separated Reports\n& Safe CSV Export"]
    AUD["Immutable Audit Trail"]
    WH["Read API & Signed\nHTTPS Webhooks"]
  end

  TA --> VAL
  TA --> AI
  AI --> VAL
  TB --> VAL
  VAL --> AR
  VAL --> AP
  VAL --> PG
  VAL --> CR
  AR --> EXC
  AP --> EXC
  PG --> EXC
  CR --> EXC
  EXC --> APP
  APP --> REP
  APP --> AUD
  APP --> WH
```

### 7.3 Level 1 — System Architecture & Trust Boundaries

```mermaid
flowchart TD
  WEB["Web Workbench\napp.domain/internal/v1\nOIDC / Session + CSRF"]
  EXT["Customer ERP / POS\napi.domain/v1\nBearer Service API Key"]

  subgraph BOUNDARY["Application & Security Boundary"]
    AUTH_INT["Session Auth + RBAC\nAdmin / Analyst / Reviewer / Dev"]
    AUTH_PUB["API Key Verifier + Scope Check\nNo Financial Approval Allowed"]
    CORE["Shared Ingestion & Query Core"]
    APPR_SVC["Approval Transaction Service\nSOLE WRITER TO LEDGER"]
  end

  subgraph DATA["Authoritative Storage (Isolated by tenant_id + RLS)"]
    DB[("PostgreSQL\nSANDBOX & PROD as Separate Tenants")]
    OBJ[("Private S3 Object Store\nSigned URL + SHA256")]
    OUTBOX["Transactional Outbox"]
  end

  subgraph ASYNC["Async Workers (Draft & Read-Only Ledger)"]
    Q["Job Queue (Redis / RabbitMQ)"]
    W_ING["Ingestion & Dedup Worker"]
    W_AI["AI Extraction Worker\nUntrusted Doc Isolation"]
    W_ENG["Deterministic Match Worker"]
    W_WH["Signed Webhook Dispatcher\nAnti-SSRF + KMS"]
    LLM["External / Hosted LLM & VLM\nZero-Training Policy"]
  end

  WEB --> AUTH_INT
  EXT --> AUTH_PUB
  AUTH_INT --> CORE
  AUTH_INT --> APPR_SVC
  AUTH_PUB --> CORE

  CORE --> DB
  CORE --> OBJ
  CORE --> OUTBOX
  APPR_SVC --> DB
  APPR_SVC --> OUTBOX

  OUTBOX --> Q
  Q --> W_ING
  Q --> W_AI
  Q --> W_ENG
  Q --> W_WH

  W_AI --> LLM
  W_ING --> DB
  W_AI --> DB
  W_ENG --> DB
  W_WH --> EXT
```

> [!DANGER] Trust Boundary & Pemisahan Gateway
>
> Internal Web UI menggunakan `app.<domain>/internal/v1` (OIDC/Session cookie + CSRF), sedangkan Public Open API menggunakan `api.<domain>/v1` (Bearer Service API Key). Worker dan AI hanya boleh menulis *draft/proposed records*. **Approval Transaction Service** adalah satu-satunya jalur mutasi saldo atau status finansial.

## 8. Model Data Relasional & Isolasi Environment

### 8.1 Keputusan Isolasi Environment

Untuk menghilangkan risiko kebocoran data `SANDBOX` ke `PRODUCTION` akibat kelalaian filter query:

- Setiap environment diwakili sebagai **Workspace / Tenant terpisah** di tabel `tenants` dengan atribut `environment ENUM('SANDBOX', 'PRODUCTION')` dan `parent_org_id`.
- Seluruh tabel bisnis memakai `tenant_id` sebagai bagian dari **PostgreSQL Row-Level Security (RLS)** dan composite FK `(tenant_id, id)`. Kredensial `SANDBOX` secara struktural terikat pada `tenant_id` sandbox dan mustahil mengakses data production.

### 8.2 Tabel Inti

Tipe data: ID = `UUID`, uang = `BIGINT` (IDR bulat, serialisasi JSON string), kuantitas = `NUMERIC(18,6)`, tanggal bisnis = `DATE`, timestamp = `TIMESTAMPTZ` (UTC).

| Tabel | Kolom Kunci & Relasi | Unique / Constraint |
|---|---|---|
| `tenants`, `users`, `memberships` | `org_id`, `environment` (SANDBOX/PROD), `user_id`, `roles[]`, `revoked_at` | `(tenant_id, user_id)` |
| `tenant_policies` | `tenant_id`, `enabled_domains` (AR/AP/PG/CR), `amount_tolerance_idr` (default 0), `rounding_policy`, `api_batch_mode` (STRICT/QUARANTINE_INVALID), `pph23_suggestion_enabled`, `updated_by` | `PK(tenant_id)` |
| `artifacts` | `tenant_id`, `object_key`, `sha256`, `media_type`, `scan_status`, `retention_until` | `(tenant_id, id)` |
| `ingestion_batches`, `import_rows` | `tenant_id`, `channel` (API/MANUAL), `source_namespace`, `schema_version`, `actor_type/id`, `status`, `row_no`, `validation_errors` | `(tenant_id, source_namespace, batch_key)` |
| `counterparties` | `tenant_id`, `source_key`, `normalized_name`, `aliases[]`, `npwp_optional` | `(tenant_id, source_key)` |
| `invoices`, `invoice_lines` | `type` (SALES/PURCHASE), `counterparty_id`, `external_id`, `revision`, `total_amount`, `tax_basis`, `service_date`, `item_key`, `qty`, `unit`, `unit_price`, `supersedes_id` | `(tenant_id, source_namespace, type, external_id, revision)` |
| `bank_credits` | `account_key`, `external_id`, `booking_date`, `amount`, `narration`, `payer`, `usage_class` (UNCLASSIFIED/DIRECT/GATEWAY) | Unique reliable `external_id` per account |
| `payment_events` | `origin_kind` (DIRECT_BANK/CAPTURED_GATEWAY), `origin_id`, `amount`, `customer_id` | `(tenant_id, origin_kind, origin_id)` |
| `allocation_entries` | `payment_event_id`, `sales_invoice_id`, `amount`, `approval_id`, `reversal_of` | Idempotent effect key; `amount > 0` |
| `adjustment_entries` | `invoice_id`, `amount`, `category` (PPH23/BANK_FEE/CREDIT_NOTE/OTHER), `evidence_id`, `approval_id`, `reversal_of` | Non-cash only; `amount > 0` |
| `contracts`, `contract_versions`, `contract_terms` | `counterparty_id`, `artifact_id`, `effective_from/to`, `status`, `kind`, `item_key`, `price`, `unit`, `tax_basis`, `quote`, `page_no` | No overlapping approved effective range per scope |
| `purchase_orders`, `po_lines`, `goods_receipts`, `gr_lines` | `po_ref`, `vendor_id`, `ordered_qty`, `unit_price`, `accepted_qty`, `returned_qty`, `qty_basis`, `revision_of`, `approved_by` | `(tenant_id, po_ref, line_id)` |
| `ap_eligibility_entries` | `po_line_id`, `purchase_invoice_line_id`, `eligible_qty/amount`, `billed_qty/amount`, `state`, `approval_id`, `reversal_of` | Unique active approval per invoice line |
| `store_transactions`, `settlement_batches`, `settlement_items`, `settlement_bank_links` | `merchant_key`, `provider_key`, `payment_id`, `batch_id`, `gross`, `fee`, `adjustment`, `net`, `expected_payout_date`, `bank_credit_id` | Unique active bank credit & batch link (MVP 1:1) |
| `cases`, `case_events` | `domain`, `fingerprint`, `reason_code`, `delta_amount`, `owner_id`, `status`, `evidence_refs` | 1 active case per stable fingerprint |
| `proposals`, `approvals` | `type`, `payload_json`, `proposer_id`, `expected_versions`, `reviewer_id`, `decision`, `reason` | `CHECK (reviewer_id <> proposer_id)` |
| `integration_apps`, `api_key_verifiers`, `api_idempotency` | `tenant_id`, `source_namespaces[]`, `scopes[]`, `state`, `verifier_hash`, `key_prefix`, `idempotency_key`, `payload_hash` | Unique `(app_id, route, idempotency_key)` |
| `webhook_subscriptions`, `webhook_events`, `webhook_deliveries` | `verified_https_url`, `event_types[]`, `secret_encrypted` (KMS envelope encryption), `event_id`, `attempt_no`, `next_retry_at`, `state` | Unique `(event_id, subscription_id, attempt_no)` |
| `audit_events`, `outbox_events` | `correlation_id`, `actor_id`, `action`, `target_ref`, `versions`, `reason`, `occurred_at` | Append-only DB privilege |

## 9. Canonical Schemas, Public Open API, & Webhooks

### 9.1 Canonical Datasets

- **Sales Invoice (+ Lines):** `external_id`, `revision`, `customer_key`, `issue_date`, `due_date`, `service_date`, `currency` (`IDR`), `total_amount`, `tax_basis`, `lines[]`.
- **Bank Credit:** `account_key`, `transaction_id`, `booking_date`, `direction` (`CREDIT`), `amount`, `currency`, `reference`, `payer`.
- **PO / Goods Receipt / Purchase Invoice:** `po_id`, `po_line_id`, `vendor_key`, `item_key`, `ordered_qty`, `unit`, `unit_price`, `receipt_id`, `qty_basis` (`GROSS`/`NET`), `accepted_qty`, `returned_qty`, `billed_qty`, `billed_unit_price`, `revision_of`.
- **Store Tx & Gateway Settlement:** `merchant_key`, `provider_key`, `order_id`, `payment_id`, `batch_id`, `gross`, `fee`, `adjustment`, `net`, `expected_payout_date`, `payout_reference`.

### 9.2 Public Open API Surface (`api.<domain>/v1`)

Auth: `Authorization: Bearer <service-key>` (high-entropy, disimpan hanya hash verifier). Endpoint write wajib menyertakan `Idempotency-Key`.

| Endpoint | Scope | Keterangan |
|---|---|---|
| `POST /v1/artifacts/uploads` | `artifact:write` | Signed upload URL + hash & malware scan |
| `POST /v1/ingestion/batches` | `ingest:<dataset>` | Push canonical JSON → `202 Accepted` + `batch_id` |
| `GET /v1/ingestion/batches/{id}` | `ingestion:read` | Status (`RECEIVED`/`VALIDATING`/`COMMITTED`/`PARTIALLY_COMMITTED`/`REJECTED`) + row errors |
| `GET /v1/results` | `reconciliation:read` | Cursor-paginated hasil (bedakan `PROPOSED` vs `APPROVED`, `as_of`) |
| `GET /v1/invoices/{id}/balance` | `balance:read` | Approved cash, non-cash adjustment, outstanding |
| `GET /v1/cases`, `GET /v1/cases/{id}` | `cases:read` | Ringkasan/detail exception (tanpa raw dokumen by default) |
| `GET /v1/events/{id}` | `events:read` | Recovery detail event webhook |

### 9.3 Kontrak Webhook & Keamanan

- **Events:** `ingestion.batch.committed`, `ingestion.batch.rejected`, `reconciliation.run.completed`, `case.opened`, `case.resolved`, `resolution.approved`, `contract.version.approved`, `settlement.reconciled`.
- **Payload Minimal:** `{"event_id","type","occurred_at","resource_id","resource_version","domain","environment"}` tanpa nominal sensitif atau dokumen mentah.
- **Signing:** `X-Reconcile-Timestamp` (epoch seconds) + `X-Reconcile-Signature: v1=hex(HMAC_SHA256(secret, timestamp + "." + raw_body))`. Secret disimpan menggunakan **KMS envelope encryption**.
- **Anti-SSRF & Delivery:** At-least-once, exponential backoff + jitter (maks 8x dalam 24 jam), manual redrive. Hanya public HTTPS terverifikasi, tanpa redirect, blokir IP private/loopback/link-local pada level koneksi untuk mencegah DNS rebinding.

## 10. Level 2 — Flowchart Sub-Sistem & Algoritma Inti

### 10.1 Ingestion, Cross-Channel Dedup, & Multimodal AI Extraction

```mermaid
flowchart TD
  START["Incoming Data"] --> TYPE{"Input Type?"}

  TYPE -- "PDF / Image\nInvoice, GR, Contract" --> SCAN["Malware Scan + SHA256\nStore Immutable Artifact"]
  SCAN --> READABLE{"Readable Digital\nor Clear Image?"}
  READABLE -- "No" --> MANUAL_ENTRY["Flag UNREADABLE\nManual Entry + Artifact Link"]
  READABLE -- "Yes" --> AI_EXT["AI Multimodal Extraction\nJSON Schema + Page/Quote"]
  AI_EXT --> AI_VAL["Deterministic Validator\nIDR Integer, Quote Match"]
  AI_VAL --> HUMAN_REV["Human Draft Review UI\nEdit / Confirm Unknown Fields"]
  HUMAN_REV --> NORM["Canonical Normalized Records"]
  MANUAL_ENTRY --> NORM

  TYPE -- "CSV / XLSX\nPreset Local / Custom" --> PARSE["Parse & Reject Formula Cells\nStrict IDR & Date Check"]
  PARSE --> NORM

  TYPE -- "Public API\nCanonical JSON Batch" --> IDEM["Check Idempotency-Key\n& Payload Hash"]
  IDEM -- "Same Key + Same Hash" --> REPLAY["Return Existing batch_id"]
  IDEM -- "Same Key + Diff Hash" --> ERR409["Return 409 Conflict"]
  IDEM -- "New Key" --> NORM

  NORM --> MODE{"Row Errors Found?"}
  MODE -- "No Errors" --> DEDUP["Check Canonical Identity\nvs Existing Records"]
  MODE -- "Has Errors" --> POL{"tenant_policies\napi_batch_mode?"}
  POL -- "STRICT" --> REJECT["Reject Whole Batch\nReturn Row Error Report"]
  POL -- "QUARANTINE_INVALID" --> SPLIT["Isolate Invalid Rows to Error Queue\nContinue Valid Rows"]
  SPLIT --> DEDUP

  DEDUP -- "New Record" --> COMMIT["Commit to DB + Write Outbox\nTrigger Incremental Match"]
  DEDUP -- "Identical Existing" --> SKIP["No-Op Idempotent\nZero Duplicate Effect"]
  DEDUP -- "Changed Approved Record" --> CORR["Route to Correction Queue\nNo Silent Overwrite"]
```

### 10.2 AR Matching Engine (+ Subset Sum Pruning & PPh 23 Suggestion)

```mermaid
flowchart TD
  PE["Eligible Bank Credit\nDIRECT_BANK Payment Event"] --> LOAD["Load Open IDR Invoices\nSame Tenant & Counterparty"]
  LOAD --> T1{"Tier 1: Unique Ref\n+ Customer + Fit Amount?"}
  T1 -- "Yes" --> CAND1["Propose Exact / Explicit Partial\nHigh Evidence Tier"]

  T1 -- "No" --> T2{"Tier 2: Unique Open Invoice\nSame Customer + Exact Amount?"}
  T2 -- "Yes" --> CAND2["Propose 1-to-1 Match\nMedium Evidence Tier"]

  T2 -- "No" --> T3_PREP["Tier 3: Filter outstanding <= payment\nSort: due_date ASC, issue_date ASC, id ASC\nTake Top 12 Invoices"]
  T3_PREP --> T3_RUN["Bounded Subset Sum\nMax 6 Invoices per Combo"]
  T3_RUN --> T3_RES{"Exact Sum Match?"}
  T3_RES -- "Exactly 1 Combo" --> CAND3["Propose Multi-Invoice Split"]
  T3_RES -- "More than 1 Combo" --> AMB["Open Exception: AR_AMBIGUOUS"]
  T3_RES -- "0 Combos" --> TRUNC{"Total Eligible > 12?"}
  TRUNC -- "Yes" --> SUB_EXC["Open Exception: AR_SUBSET_TRUNCATED\nManual Review Required"]
  TRUNC -- "No" --> T4_CHK{"Policy pph23_suggestion_enabled\n& Delta = 2% or Std Bank Fee?"}

  T4_CHK -- "Yes" --> CAND4["Propose Allocation +\nSuggested Non-Cash Deduction\nPPH23 / BANK_FEE - Needs Proof"]
  T4_CHK -- "No" --> UNM["Open Exception: UNMATCHED / UNKNOWN_PAYER"]

  CAND1 --> REVIEW["Analyst Review & Submit Proposal\nReviewer Independent Approval"]
  CAND2 --> REVIEW
  CAND3 --> REVIEW
  CAND4 --> REVIEW
```

### 10.3 AP Three-Way Matching & Short Shipment Flow

```mermaid
flowchart TD
  INV["Purchase Invoice Line\nbilled_qty, billed_unit_price"] --> LINK{"Valid PO Line &\nSame Unit / Tax Basis?"}
  LINK -- "No" --> UNSUP["Mark UNSUPPORTED / HOLD\nUnknown PO or Unit Mismatch"]

  LINK -- "Yes" --> GR_CHK{"Approved Goods Receipt\nExists for PO Line?"}
  GR_CHK -- "No" --> INSUF["Mark INSUFFICIENT_EVIDENCE\nAP_RECEIPT_MISSING"]

  GR_CHK -- "Yes" --> CALC["Compute Accepted Net\navailable_qty = min(ordered, accepted_net)\nminus prev_approved_billed_qty"]
  CALC --> CMP_Q{"billed_qty <= available_qty?"}
  CMP_Q -- "No" --> HOLD_Q["Status: HOLD\nAP_QTY_EXCESS\nShow Excess Qty & Amount"]

  CMP_Q -- "Yes" --> CMP_P{"billed_unit_price == po_unit_price\nWithin Tenant Tolerance?"}
  CMP_P -- "No" --> HOLD_P["Status: HOLD\nAP_PRICE_MISMATCH"]

  CMP_P -- "Yes" --> PROP["Propose AP Eligibility\nSubmit to Reviewer"]
  PROP --> REV{"Independent Reviewer\nApproves?"}
  REV -- "Approve" --> ELIG["Status: ELIGIBLE\nLock PO/GR/Invoice Lineage\nNot Auto-Paid"]
  REV -- "Reject" --> REJ["Status: REJECTED\nReturn to Exception Queue"]

  HOLD_Q --> REV_INV["Vendor Sends Revised Invoice\nImport & Link supersedes Original"]
  HOLD_P --> REV_INV
  REV_INV --> INV
```

### 10.4 Payment Gateway (PG) Triple Matching Flow

```mermaid
flowchart TD
  STX["Captured Store Transactions\nmerchant, payment_id, gross"] --> S1["Stage 1: Match by payment_id\n& Gross to Settlement Items"]
  S1 --> S1_OK{"All Items Matched\n& No Duplicates?"}
  S1_OK -- "No" --> EXC_TX["Exception: PG_TX_MISSING\nor Duplicate Item"]

  S1_OK -- "Yes" --> S2["Stage 2: Batch Waterfall\nsum(gross - documented_fee +/- adj) == net"]
  S2 --> S2_OK{"Arithmetic Matches &\nAll Fees Evidenced?"}
  S2_OK -- "No" --> EXC_FEE["Exception: PG_FEE_UNVERIFIED\nDo Not Infer Fee"]

  S2_OK -- "Yes" --> S3{"Stage 3: Unique Bank Credit\nMatches Batch Net & Ref?"}
  S3 -- "No Bank Yet" --> DUE{"Past Known\nExpected Payout Date?"}
  DUE -- "No / Unknown" --> PEND["Status: BATCH_PENDING\nIn-Transit, Not a Loss"]
  DUE -- "Yes" --> OVD["Exception: PG_BANK_PENDING_OVERDUE"]

  S3 -- "Amount Variance" --> VAR["Exception: PG_NET_VARIANCE\nShow Exact Residual"]
  S3 -- "Exact Match" --> EXCL{"Bank Credit Already Used\nfor Direct AR?"}
  EXCL -- "Yes" --> DBL["Block: PG_DOUBLE_USE\nPrevent Double Counting"]
  EXCL -- "No" --> APPR_PG["Reviewer Approves PG Link\nMark Bank Credit = GATEWAY\nClear Settlement Position Only"]
```

### 10.5 Contract-to-Invoice (CR) Flow

```mermaid
flowchart TD
  PDF["Upload Contract PDF"] --> EXT["AI Extract Structured Terms\n+ Page Number & Exact Quote"]
  EXT --> REV_T{"Reviewer Verifies\nTerms & No Date Overlap?"}
  REV_T -- "Reject / Edit" --> EDIT["Analyst Corrects Draft\nRetain Change Provenance"]
  EDIT --> REV_T
  REV_T -- "Approve" --> IMM["Immutable Approved\nContract Version"]

  INV_L["Sales / Purchase Invoice Line\nwith service_date"] --> SEL{"Find Approved Version\nMatching service_date & Scope?"}
  IMM --> SEL

  SEL -- "Not Found / Ambiguous" --> INSUF_CR["Finding: INSUFFICIENT_EVIDENCE"]
  SEL -- "Unsupported Pricing\nTiered / Success Fee" --> UNSUP_CR["Finding: UNSUPPORTED"]
  SEL -- "Found & Equal Tax Basis" --> DET["Deterministic Calculation\nexpected = qty * price - discount\ndelta = actual - expected"]
  DET --> EQ{"delta == 0?"}
  EQ -- "Yes" --> COMP["Finding: COMPLIANT"]
  EQ -- "No" --> MIS["Finding: MISMATCH\nPossible Underbilling / Overbilling\nOpen Case - No Auto AR Posting"]
```

## 11. Level 3 — Low-Level Execution Flows & State Machines

### 11.1 Atomic Approval & Concurrency Control Sequence

```mermaid
sequenceDiagram
  autonumber
  actor A as Finance Analyst
  actor R as Finance Reviewer
  participant API as Approval Service
  participant DB as PostgreSQL (RLS)
  participant OB as Transactional Outbox

  A->>API: POST /internal/v1/proposals (allocations + expected_versions)
  API->>DB: Insert proposal (status = SUBMITTED, proposer_id = A)
  API-->>A: 201 Created (proposal_id)

  R->>API: POST /internal/v1/proposals/{id}/decision (APPROVE + Idempotency-Key)
  API->>API: Verify Tenant RLS & Role == Reviewer
  API->>API: Check Idempotency-Key (replay -> return saved result)
  API->>DB: BEGIN TRANSACTION
  API->>DB: SELECT proposal FOR UPDATE

  alt reviewer_id == proposer_id
    API->>DB: ROLLBACK
    API-->>R: 403 Forbidden (Self-Approval Prohibited)
  else proposal status != SUBMITTED
    API->>DB: ROLLBACK
    API-->>R: 409 Conflict (Already Decided / Stale)
  else Valid Actor & State
    API->>DB: SELECT payment_event & invoices FOR UPDATE ORDER BY id ASC
    Note over API,DB: Sorted UUID locking prevents DB deadlocks

    alt version != expected_version OR amount > remaining_balance
      API->>DB: UPDATE proposal SET status = STALE
      API->>DB: COMMIT
      API-->>R: 409 Conflict (Stale Data - Regenerate Proposal)
    else All Invariants Pass
      API->>DB: INSERT allocation_entries (append-only)
      API->>DB: UPDATE invoices & payment_event (version + 1, recompute status)
      API->>DB: INSERT approvals & audit_events (append-only)
      API->>OB: INSERT outbox_events (resolution.approved)
      API->>DB: COMMIT
      API-->>R: 200 OK (Approved + Updated Balances)
    end
  end
```

### 11.2 Public Open API Push & Signed Webhook Sequence

```mermaid
sequenceDiagram
  autonumber
  participant ERP as Customer ERP / System
  participant PUB as Public API (api.domain/v1)
  participant DB as PostgreSQL
  participant W as Ingestion & Match Worker
  participant WH as Webhook Dispatcher
  participant KMS as KMS / Secrets Manager

  ERP->>PUB: POST /v1/ingestion/batches (Bearer Key + Idempotency-Key + JSON)
  PUB->>DB: Verify API Key Hash, Tenant Env & Scopes
  PUB->>DB: Reserve Idempotency-Key + SHA256(body)
  alt Key Exists with Different Hash
    PUB-->>ERP: 409 Conflict
  else New Valid Request
    PUB->>DB: Stage Batch (status = RECEIVED) + Outbox Job
    PUB-->>ERP: 202 Accepted (batch_id, status_url)
  end

  W->>DB: Pull Job -> Validate, Dedup, Commit Batch + Outbox (batch.committed)
  W->>DB: Trigger Incremental Reconciliation for Affected Records

  WH->>DB: Poll Outbox Event (resolution.approved / batch.committed)
  WH->>WH: Validate Callback URL (HTTPS only, No Redirect, Block Private IP / DNS Rebinding)
  WH->>KMS: Decrypt webhook_subscriptions.secret_encrypted
  WH->>WH: Sign raw_body with HMAC-SHA256(secret, timestamp + "." + raw_body)
  WH->>ERP: POST Callback (Minimal Metadata Payload + X-Reconcile-Signature)

  alt Receiver Returns 2xx
    WH->>DB: Mark Delivery DELIVERED
    ERP->>PUB: GET /v1/results?as_of=... (Bearer Key)
    PUB-->>ERP: 200 OK (Explicit APPROVED / PROPOSED State)
  else Receiver Timeout / 429 / 5xx
    WH->>DB: Schedule Retry (Exp Backoff + Jitter, Max 8x / 24h, Same event_id)
  else Retries Exhausted / 4xx
    WH->>DB: Mark FAILED (Dead-Letter visible in Developer Portal for Redrive)
  end
```

### 11.3 Entity State Machines

**Invoice Balance Lifecycle:**

```mermaid
stateDiagram-v2
  [*] --> OPEN : Batch Committed (outstanding = face_value)
  OPEN --> PARTIAL : Approved Cash or Non-Cash Adjustment\n(0 < outstanding < face_value)
  OPEN --> SETTLED : Approved Cash + Adjustment\n(outstanding = 0)
  PARTIAL --> PARTIAL : Additional Partial Allocation / Reversal
  PARTIAL --> SETTLED : Final Approved Allocation / Adjustment\n(outstanding = 0)
  PARTIAL --> OPEN : Approved Compensating Reversal\n(outstanding = face_value)
  SETTLED --> PARTIAL : Approved Compensating Reversal\n(outstanding > 0)
  SETTLED --> OPEN : Full Approved Compensating Reversal\n(outstanding = face_value)
```

**Exception Case Lifecycle:**

```mermaid
stateDiagram-v2
  [*] --> OPEN : Engine Detects Mismatch / Ambiguity / Hold
  OPEN --> IN_REVIEW : Analyst Assigned & Investigating
  IN_REVIEW --> RESOLUTION_SUBMITTED : Analyst Submits Resolution / Adjustment Proposal
  RESOLUTION_SUBMITTED --> RESOLVED : Independent Reviewer Approves\n(Monetary Change or Follow-Up Only)
  RESOLUTION_SUBMITTED --> IN_REVIEW : Reviewer Rejects Proposal (with Reason)
  RESOLVED --> REOPENED : New Source Revision / Late Receipt / Reversal Arrives
  REOPENED --> IN_REVIEW : Analyst Resumes Investigation
```

## 12. Operasi, Keamanan, & Struktur Repositori

- **Observability:** Correlation ID lintas API/Worker/Webhook; PII-safe logging (tanpa raw dokumen, mutasi penuh, atau secret di log).
- **Backup & Recovery:** Daily encrypted DB backup, RPO ≤24h / RTO ≤8h teruji via restore drill.

```text
reconcileops/
  apps/web/                 # React/Next.js finance workbench + Developer Portal
  apps/api/                 # Modular monolith (Java Spring Boot atau NestJS)
    modules/{identity,policies,ingestion,ar,ap,pg,contracts,cases,approvals,reports,audit,webhooks}/
  apps/worker/              # Async jobs: extraction, normalization, matching, webhook delivery
  packages/domain/          # Fixed-point IDR money, invariants, state machines
  packages/reconciliation/  # Deterministic rules & synthetic UAT fixtures
  db/migrations/            # Versioned SQL migrations + RLS policies
  tests/{unit,integration,e2e,security,fixtures}/
  docs/{01-BRD,02-PRD,03-SRS}.md
```
