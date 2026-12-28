## 1. Ringkasan Eksekutif

Perusahaan B2B di Indonesia yang menerbitkan maupun menerima ratusan hingga ribuan faktur per bulan harus memastikan kesesuaian antara kontrak atau PO, bukti pengiriman, invoice, settlement gateway, dan mutasi bank. Software akuntansi atau ERP mengelola pencatatan standar, tetapi data lintas sumber di lapangan sering tidak terstruktur (PDF atau foto surat jalan berbeda format, narasi mutasi bank tidak seragam, potongan PPh 23 atau biaya admin, hingga revisi parsial).

**ReconcileOps** adalah *independent financial control layer* yang menggabungkan **AI Document & Data Extraction** (mengubah dokumen kotor menjadi data terstruktur lengkap dengan sitasi bukti) dan **Deterministic Reconciliation Engine** (perhitungan rupiah pasti, *human-in-the-loop approval*, dan audit trail *immutable*).

> [!GOLD] Posisi Produk
>
> ReconcileOps bekerja di atas data yang sudah dimiliki perusahaan (read-only terhadap sistem sumber). Produk ini **bukan** pengganti ERP, software akuntansi, general ledger, atau payment gateway, serta tidak mengeksekusi transfer dana.

Produk dirancang modular untuk mendukung empat kontrol dalam satu workspace — **AR (Invoice vs Bank)**, **AP (PO vs Goods Receipt vs Vendor Invoice)**, **PG (Store Tx vs Gateway Settlement vs Bank)**, dan **CR (Kontrak vs Invoice)** — namun rilis MVP difokuskan pada satu *wedge domain* terlebih dahulu sesuai hasil discovery pilot.

## 2. Riset Pasar & Analisis Peluang AI (Indonesia)

### 2.1 Konteks Pasar & Kompetitor

- **Atradius 2025 (Indonesia):** Rata-rata 49% nilai invoice B2B berstatus overdue. Masalah ini mencakup likuiditas dan administrasi penagihan, tidak seluruhnya disebabkan rekonsiliasi. ([Laporan Atradius](https://group.atradius.com/knowledge-and-research/reports/b2b-payment-practices-trends-indonesia-2025))
- **Paper.id:** Menyediakan buyer/supplier portal, invoicing, pembayaran, three-way matching, OCR, dan integrasi ERP. ([Buyer Portal](https://www.paper.id/enterprise-solution/buyer-portal), [Pricing](https://www.paper.id/pricing))
- **Mekari Jurnal / Mekari ERP:** Menyediakan pencocokan multi-invoice, selisih biaya/pajak, dan rekomendasi AI bank reconciliation di dalam ekosistem akuntansinya. ([AI Bank Reconciliation](https://erp.mekari.com/fitur/ai-bank-reconciliation))
- **Accurate & Software Akuntansi Lokal:** Kuat pada pembukuan, faktur pajak, dan pelaporan keuangan, namun terbatas dalam menangani dokumen non-standar lintas vendor/bank tanpa input manual.
- **Spesialis Dispute & Document AI:** [Paysetra](https://paysetra.com/accounts-receivable-automation/dispute-management/) dan [Verity AI DMS](https://www.verityteknologi.com/produk/ai-document-management-system/).

### 2.2 Celah Pasar AI Invoice Reconciliation

Software akuntansi umumnya gagal pada proses rekonsiliasi bukan di rumus penjumlahannya, melainkan karena **input lintas sumbernya kotor dan tidak seragam**. Peran AI (LLM/VLM) difokuskan pada transformasi *unstructured → structured*, sedangkan perhitungan rupiah dan keputusan finansial tetap deterministik.

| Angle / Wedge | Pain Nyata di Lapangan (Indonesia) | Peran AI yang Bernilai Tinggi | Target Early Adopter | Catatan Risiko Pasar |
|---|---|---|---|---|
| **AR Matching** (Invoice vs Mutasi Bank) | Format mutasi BCA/Mandiri/BRI berbeda; nama pengirim beda dengan nama PT; 1 transfer bayar 3–5 invoice; selisih PPh 23 (2%) & biaya BI-FAST/RTGS/SKN. | Normalisasi narasi mutasi bank, *fuzzy payer resolution*, ekstraksi bukti transfer, saran kandidat potongan PPh 23/admin. | Jasa B2B, agensi, distributor, SaaS B2B | Kompetitor akuntansi mulai masuk; harus unggul di lintas bank & exception pajak/parsial. |
| **AP Three-Way Matching** (PO vs Surat Jalan vs Vendor Invoice) | Format invoice & surat jalan tiap vendor berbeda (PDF, scan miring, foto HP dengan coretan retur); risiko *overpay* akibat *short shipment* atau *duplicate billing*. | **Multimodal Document Extraction** (PDF/foto invoice & surat jalan → JSON line-item + sitasi halaman) lalu validasi qty/harga deterministik. | Distributor, manufaktur, F&B chain, konstruksi | ROI paling langsung terasa (cegah salah bayar); sulit ditiru software akuntansi standar. |
| **Contract-to-Invoice (CR)** | Kontrak tarif/retainer/diskon/addendum tersimpan di PDF tebal; finance sering salah tagih (*underbilling*) atau vendor *overcharge*. | Ekstraksi klausa harga, periode efektif, diskon, dan termin + kutipan halaman untuk dicek ke line item invoice. | Jasa B2B, logistik, properti/sewa, outsourcer | Frekuensi kejadian lebih jarang dibanding AR/AP harian; lebih kuat sebagai pendamping AR/AP. |
| **PG Settlement** (Toko vs Gateway vs Bank) | Selisih gross vs net akibat MDR/fee gateway, payout tertunda (*in-transit*), pencatatan ganda antara pembayaran customer dan cairnya settlement ke bank. | Normalisasi laporan settlement lintas format & deteksi anomali fee/residual. | E-commerce, ticketing, omnichannel retail | Membutuhkan data settlement riil; refund/chargeback kompleks ditunda ke Phase 2. |

> [!INFO] Hipotesis Peluang
>
> Sumber publik belum membuktikan *willingness-to-pay* spesifik untuk setiap wedge di atas. Seluruh hipotesis wajib divalidasi melalui interview dan pilot menggunakan data nyata pelanggan.

## 3. Tujuan Bisnis, Stakeholder, & Kriteria Keberhasilan

### 3.1 Tujuan Bisnis & Target KPI Pilot

| ID | Tujuan Bisnis | Target Outcome / KPI Pilot (Hipotesis) |
|---|---|---|
| BG-01 | Mempercepat proses rekonsiliasi & investigasi selisih | ≥30% penurunan median waktu review per kasus setara |
| BG-02 | Menjaga integritas saldo & mencegah salah bayar/salah tutup | 0 *false auto-close*; tidak ada over-allocation / AP overbilling |
| BG-03 | Mengurangi mismatch tagihan terhadap kontrak/PO | ≥90% *validated finding precision*; temuan dipisah dari kas nyata |
| BG-04 | Meningkatkan auditabilitas & transparansi keputusan | 100% approval/resolution memiliki sumber, aktor, waktu, alasan, bukti |
| BG-05 | Validasi komersial pada segmen target | ≥2 pilot berbayar dari 15 wawancara dan ≥3 pilot aktif |
| BG-06 | Mengurangi kerja manual input pada klien terintegrasi | Track A (Upload): time-to-value <10 menit; Track B (API): ≥80% record via API |

### 3.2 Pemangku Kepentingan (Stakeholder)

| Stakeholder | Kepentingan | Tanggung Jawab / Keputusan |
|---|---|---|
| Owner / CFO | Cash flow, pencegahan kebocoran/overpay, kontrol risiko | Sponsor, anggaran, go/no-go `(perlu dilengkapi)` |
| Finance Manager | Akurasi saldo, kontrol internal, closing tepat waktu | Approver kebijakan & Reviewer independen |
| AR / AP / Finance Analyst | Menyelesaikan rekonsiliasi harian lebih cepat | Upload/import, review kandidat, kumpulkan bukti, ajukan resolution |
| Operations / Gudang / Contract Owner | Kebenaran penerimaan barang (GR/retur) dan terms kontrak | Konfirmasi accepted qty, retur, dan terms efektif |
| Auditor / Internal Control | Traceability end-to-end | Read-only audit trail & evidence sampling |
| IT / Security | Keamanan data finansial, akses, retention | Approve integrasi, policy retention, incident handling |
| Developer / Integration Owner | API stabil, sandbox, monitoring sync (Track B) | Konfigurasi app/keys, mapping payload, webhook consumer |
| Buyer / Vendor Eksternal | Klarifikasi selisih/revisi invoice | Tidak dibuat akun pada MVP; klarifikasi dilakukan di luar aplikasi |

## 4. Perbandingan AS-IS vs TO-BE

| Tahap | AS-IS (Hipotesis Discovery) | TO-BE (ReconcileOps) | Kontrol |
|---|---|---|---|
| Intake Data & Dokumen | Download Excel/CSV manual, terima PDF/foto via WA/email, ketik ulang ke spreadsheet | **Track A:** Upload CSV/XLSX/PDF (preset template lokal) + AI draft extraction. **Track B:** Customer Push Open API. | Pipeline validasi, normalisasi, & dedup tunggal lintas channel |
| Matching AR | VLOOKUP manual, tebak narasi bank, cek potongan PPh 23 manual | Kandidat rule-based + *suggested deduction* (PPh 23 / admin fee) dengan bukti | Wajib Reviewer approval, no double allocation |
| Matching AP | Cek manual PO vs surat jalan (sering ada coretan retur) vs tagihan vendor | 3-way matching per PO line berbasis *accepted net qty* + *hold* otomatis atas kelebihan tagih | Revisi invoice pakai *supersedes*, bukan overwrite |
| Matching PG | Bandingkan omzet toko vs laporan gateway vs mutasi bank di Excel | Waterfall Gross → Fee terdokumentasi → Net → Bank Credit | Pemisahan tegas *customer payment* vs *settlement clearing* |
| Contract Check | Spot-check manual ke PDF kontrak/addendum | AI ekstrak terms + kutipan halaman → Reviewer approve → CR rule check | Tidak ada verdict CR tanpa terms berstatus APPROVED |
| Exception & Closing | Tersebar di chat/WA/Excel tanpa histori jelas | Exception workbench terpusat (PIC, evidence, alasan, timeline) + ekspor terpisah per domain | Separation of duties; draft export, bukan auto-posting GL |

## 5. Aturan Bisnis (Business Rules)

> [!DANGER] Batasan Kepatuhan & Integritas
>
> Aturan BR-01 hingga BR-12 bersifat *non-negotiable*. Sistem dilarang melakukan *auto-close* invoice, *auto-post* jurnal, atau mengizinkan *self-approval* dalam kondisi apa pun.

- **BR-01 (Tenant & Environment Isolation):** Setiap workspace hanya mengakses data miliknya; lingkungan `SANDBOX` terisolasi penuh dari `PRODUCTION`.
- **BR-02 (Immutable Source & Lineage):** File/payload sumber dan record yang sudah disetujui bersifat *immutable*. Koreksi dilakukan melalui revisi (*supersedes*) atau *compensating reversal*, bukan overwrite atau hard-delete.
- **BR-03 (Pemisahan Metrik Finansial):** Wajib memisahkan *cash received*, *applied cash*, *unapplied cash*, *invoice face value*, *approved non-cash adjustment* (misal PPh 23/potongan), *outstanding*, AP *eligible/held*, PG *in-transit/residual*, dan *unverified CR findings*. Dilarang menjumlahkan temuan atau selisih antar domain sebagai kerugian pasti.
- **BR-04 (Separation of Duties):** Hanya approval Reviewer yang mengubah status atau saldo finansial. Analyst tidak boleh menyetujui proposal sendiri meski memiliki multi-role; Admin dan akun service API tidak memiliki hak approval finansial.
- **BR-05 (Evidence-Backed Adjustments):** Selisih nominal (termasuk indikasi PPh 23 2% atau biaya admin bank) tidak otomatis menutup invoice. Penyesuaian non-kas wajib disertai kategori, bukti pendukung (misal bukti potong/credit note), dan persetujuan Reviewer.
- **BR-06 (AI Guardrails):** AI tidak boleh mengarang terms yang tidak ada di dokumen sumber, tidak boleh menghitung final ledger rupiah, dan tidak boleh mengeksekusi approval. Setiap ekstraksi wajib menyertakan lokasi bukti (halaman/kutipan) dan disetujui manusia.
- **BR-07 (Effective-Dated Contracts):** Kontrak/addendum berlaku berdasarkan tanggal efektif dan `service_date`. Jika kontrak atau tanggal tidak pasti, sistem menandai `INSUFFICIENT_EVIDENCE` atau `UNSUPPORTED`, bukan `MISMATCH`.
- **BR-08 (Non-Double Counting):** Temuan *underbilling* CR bukan piutang (AR) baru sebelum ada revisi faktur resmi. Pembayaran customer via gateway hanya diakui sekali; pencairan settlement ke bank melunasi *settlement clearing*, bukan alokasi AR kedua.
- **BR-09 (AP Accepted Basis):** Basis kelayakan bayar AP adalah *approved accepted net quantity* (setelah retur terverifikasi), bukan sekadar *ordered quantity* atau surat jalan yang belum disahkan.
- **BR-10 (Bukan Layanan Keuangan / Legal / Pajak):** Produk tidak menyimpan atau mentransfer dana, tidak mengeksekusi pembayaran, tidak melakukan auto-posting GL/e-Faktur, dan tidak memberikan opini pajak/hukum/audit resmi.
- **BR-11 (API & Channel Parity):** Open API adalah API terotorisasi untuk integrasi sistem pelanggan (push), bukan akses publik anonim. Record dengan identitas sumber yang sama lintas API dan manual tidak boleh menggandakan efek finansial.
- **BR-12 (Data Privacy & Training):** Data pelanggan tidak digunakan untuk melatih model AI tanpa persetujuan tertulis eksplisit.

## 6. Business Requirements & Traceability

Prioritas: **P0** = wajib untuk pilot sesuai wedge terpilih; **P0-API** = wajib untuk pilot Track B (API-first); **P1** = setelah validasi pilot (Phase 2).

| ID | Requirement | Prioritas | Mapping PRD | Kriteria Penerimaan Bisnis |
|---|---|---|---|---|
| B-01 | Workspace multi-tenant, isolasi sandbox/prod, dan RBAC | P0 | P-01 | Data tenant A/sandbox tidak dapat diakses tenant B/production |
| B-02 | Konsolidasi invoice & pembayaran lintas format (upload template lokal & API) | P0 | P-02, P-03, P-16 | File/batch valid terlacak ke sumber; duplicate tidak menggandakan saldo |
| B-03 | Matching pembayaran AR ke invoice (exact, multi-invoice, partial, saran PPh 23/admin) | P0 (Wedge AR) | P-04, P-05 | Kandidat dan saldo setelah review sesuai bukti; 0 false auto-close |
| B-04 | Exception workbench terpusat dengan PIC, bukti, dan workflow resolusi | P0 | P-06 | Setiap selisih/ambigu memiliki owner, kategori, bukti, dan histori |
| B-05 | Ekstraksi & pengelolaan terms kontrak efektif dengan bukti halaman | P0 (Wedge CR) | P-07, P-08 | Terms disetujui Reviewer; versi historis terjaga tanpa overlap |
| B-06 | Pemeriksaan invoice terhadap terms kontrak efektif | P0 (Wedge CR) | P-09 | Expected vs actual & bukti dapat diverifikasi; unsupported dipisah |
| B-07 | Penyelesaian kasus & non-cash adjustment/reversal terkendali | P0 | P-05, P-06 | Adjustment/reversal beralasan, berbukti, disetujui pihak independen |
| B-08 | Pelaporan terpisah per domain & audit trail immutable | P0 | P-10, P-11 | Total ekspor konsisten dengan ledger; setiap aksi dapat direkonstruksi |
| B-09 | Instrumentasi validasi ROI & akurasi pilot | P0 | P-12 | KPI per workspace memiliki denominator, periode, dan gold-label |
| B-10 | Native provider pull connector (bank/ERP/gateway) & billing schedule | P1 | Roadmap | ROI pilot lulus; izin akses & dokumentasi provider terverifikasi |
| B-11 | AP three-way matching (PO, accepted receipt, purchase invoice) | P0 (Wedge AP) | P-13 | Kasus 50 PO / 45 accepted / 50 billed → HOLD Rp1jt; revisi 45 → ELIGIBLE |
| B-12 | PG settlement reconciliation (store tx, settlement report, bank credit) | P0 (Wedge PG) | P-14 | Gross Rp1jt, fee Rp25rb, bank Rp975rb → MATCHED; tidak double-count |
| B-13 | Boundary tegas AR, AP, dan PG settlement clearing | P0 | P-10, P-14 | Kas customer, payable vendor, dan payout gateway tidak pernah dicampur |
| B-14 | Pelacakan revisi dokumen (*supersedes*) dan pelepasan *hold* | P0 | P-06, P-13 | Dokumen lama & revisi tersimpan; hold hanya lepas via review |
| B-15 | Developer Portal, sandbox terisolasi, dan lifecycle API credentials | P0-API | P-15 | Admin approve production app; key scoped, rotate/revoke instan |
| B-16 | Public push API dengan validasi & dedup bersama jalur manual | P0-API | P-16 | Record identik via API + manual menghasilkan 1 entitas; opsi quarantine row |
| B-17 | Result Read API & outbound signed webhooks | P0-API | P-17 | Webhook HMAC-SHA256, minimal payload, retry/redrive, bedakan proposal vs approved |
| B-18 | Continuous incremental reconciliation & integration health dashboard | P0-API | P-18 | Incremental job jalan per commit tanpa mengubah approval lama |
| B-19 | Multimodal AI extraction untuk dokumen vendor/pembayaran kotor (PDF/scan/foto) | P0 (Wedge AP/AR) | P-02, P-07, P-13 | Ekstraksi draft dengan evidence locator + wajib human review |

## 7. Model Bisnis & Hipotesis Pricing (Two-Track)

Untuk menghindari ketidakcocokan antara daya beli UKM dan biaya integrasi developer, monetisasi dan onboarding dibagi menjadi dua jalur:

| Track | Segmen Target | Jalur Onboarding Utama | Hipotesis Harga Uji (Belum Final) | Fokus Value |
|---|---|---|---|---|
| **Track A: Upload-First (SME / Mid-Market)** | Jasa B2B, distributor menengah, F&B, agensi (tanpa tim dev khusus) | Upload manual CSV/XLSX/PDF/foto + preset template bank/ERP lokal (BCA, Mandiri, BRI, Accurate, Jurnal, Midtrans) | Rp499.000 – Rp1.999.000 / bulan | Time-to-value <10 menit, beresin data kotor & cegah salah bayar |
| **Track B: API-First (Mid-Enterprise / Tech)** | Perusahaan dengan ERP/POS internal & tim IT/Developer | Customer Push Open API + Sandbox + Signed Webhooks + Manual fallback | Mulai Rp3.500.000 – Rp10.000.000+ / bulan + setup fee | Continuous automated reconciliation & kontrol audit lintas sistem |

> [!TIP] Catatan Monetisasi & ROI
>
> Retry API identik (idempotent) tidak dihitung menambah volume billable. Jangan menerapkan skema *% of recovery* sebelum definisi recovery dan atribusi disepakati secara legal.
>
> Ilustrasi ROI administratif (sintetis): 6 jam/minggu × 4 minggu × Rp50.000/jam = Rp1.200.000/bulan; efisiensi 40% = Rp480.000/bulan (belum termasuk pencegahan *overpayment* AP atau penagihan *underbilling* yang terverifikasi).

## 8. Risiko Bisnis & Mitigasi

| Risiko | Dampak | Mitigasi / Owner |
|---|---|---|
| Scope overload (bangun 4 domain sekaligus di MVP) | Gagal rilis / burn out | Kunci Phase 1 di 1 wedge domain sesuai pilot pertama; domain lain di balik feature flag / Product |
| Mismatch pricing UKM vs integrasi API | Onboarding macet karena klien tak punya dev | Pisahkan Track A (Upload-First + template lokal) dan Track B (API-First) / Product |
| Tidak ada *willingness-to-pay* | Bisnis tidak viable | Discovery 15 perusahaan + *concierge audit* + pilot berbayar sebelum full build / Product |
| Format dokumen/bank sangat beragam | Biaya onboarding tinggi | Preset mapping reusable + AI multimodal draft extraction / Engineering |
| False matching / double allocation / overpay | Kesalahan saldo fatal | Deterministic rules, DB row-locking, reviewer approval, regression tests / Engineering + Finance |
| Hallucinated AI extraction | Salah tagih / salah bayar | Wajib evidence locator (page/quote), schema validation, human approval / Product |
| Kebocoran data finansial / key leakage | Hilang kepercayaan & risiko hukum | Tenant/env isolation, encryption/KMS, RBAC, anti-SSRF, revoke/rotate key / Security |
| Invoice overdue karena likuiditas, bukan admin | Produk dianggap tidak menaikkan kas | Edukasi pemisahan risiko kredit vs efisiensi kontrol; jangan janjikan collection / Finance |

## 9. Discovery, Validasi Bisnis, & Go/No-Go Playbook

### 9.1 Panduan Interview Finance (Target: 15 Perusahaan)

Sebelum menulis kode penuh, gali bukti kasus nyata (bukan opini hipotetis):

1. Ceritakan kejadian terakhir bulan ini saat ada selisih pembayaran customer, salah tagih vendor, atau barang retur — bagaimana tim menyadarinya dan berapa lama menyelesaikannya?
2. Berapa volume invoice (AR/AP) dan mutasi bank per bulan, serta berapa jam per minggu tim finance habis untuk mencocokkannya?
3. Dokumen apa yang paling sering menyulitkan formatnya (mutasi bank berbeda, bukti potong PPh 23, foto surat jalan coretan, atau kontrak PDF)?
4. Software apa yang dipakai sekarang (Accurate, Jurnal, Paper.id, SAP, Excel), dan mengapa proses ini masih harus keluar ke Excel atau chat?
5. Siapa yang menyetujui penyesuaian/pembayaran? Apakah tersedia sampel 1 bulan data (boleh disamarkan/redacted) untuk uji coba gratis (*concierge audit*)?

### 9.2 Tahapan Validasi & Release Gates

1. **Concierge Audit (Sprint 0):** Minta sampel nyata 100–300 invoice/transaksi atau 20 set PO–GR–Invoice / kontrak dengan izin tertulis/NDA. Jalankan ekstraksi dan pencocokan semi-manual lalu minta Finance Reviewer memvalidasi hasilnya.
2. **Gate G0 (Problem & Data Proven):** Minimal 3 calon pilot memberikan izin akses data nyata dan minimal 2 bersedia masuk pilot berbayar (harga uji). Sponsor menyetujui **1 primary wedge domain**, retention policy, dan KPI baseline.
3. **Gate G1 (Pilot Release Ready):** Seluruh UAT security, tenant/sandbox isolation, financial invariants, backup/restore drill, dan akurasi pada *gold-labelled dataset* lulus.
4. **Gate G2 (Commercial Go/No-Go):** Evaluasi hasil pilot berbayar terhadap KPI. Jika calon pelanggan tidak mau memberi data atau tidak ada kesediaan membayar, persempit wedge atau hentikan pengembangan.

**Matriks Persetujuan Dokumen:** Product Owner `(perlu dilengkapi)` · Finance Sponsor `(perlu dilengkapi)` · Security Owner `(perlu dilengkapi)` · Engineering Lead `(perlu dilengkapi)`.
