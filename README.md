# KHO HÀNG – Hệ thống quản lý kho linh kiện máy tính, máy in, camera

Web app quản lý xuất nhập tồn theo serial, bảo hành, công nợ khách hàng và nhà cung cấp, nhiều người dùng có phân quyền.
Chạy trên **Cloudflare Workers**, dữ liệu lưu ở **Cloudflare D1** (SQLite). Giao diện tiếng Việt, dùng được trên máy tính và điện thoại.

## Chức năng

| Nhóm | Chức năng |
|---|---|
| Kho hàng | Phiếu nhập (từ nhà cung cấp), phiếu xuất (bán cho khách), quét serial bằng máy quét mã vạch, tồn kho thời gian thực, cảnh báo hàng dưới mức tối thiểu, in phiếu, hủy phiếu (tự hoàn tồn, serial, thanh toán) |
| Serial | Mỗi máy/linh kiện có serial riêng: biết nhập từ NCC nào, ngày nào, bán cho ai, hạn bảo hành khách và hạn bảo hành của NCC |
| Bảo hành | Tra serial → biết còn hạn hay không, tạo phiếu tiếp nhận, theo dõi trạng thái (tiếp nhận → đang xử lý → gửi hãng → xong → trả khách), lịch sử bảo hành theo serial, in phiếu nhận |
| Công nợ | Công nợ phải thu khách hàng, phải trả nhà cung cấp, sổ chi tiết từng đối tác có số dư lũy kế, phiếu thu/chi, thanh toán ngay khi lập phiếu |
| Báo cáo | Nhập – xuất – tồn theo kỳ, tổng quan, xuất Excel (CSV), nhật ký thao tác |
| Người dùng | Không giới hạn số tài khoản, 6 vai trò, khóa tài khoản là đăng xuất ngay, chặn đoán mật khẩu |

### Vai trò và quyền

| Quyền | Quản trị | Quản lý | Thủ kho | Bán hàng | Kế toán | Kỹ thuật |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Xem / sửa hàng hóa | ✓ | ✓ | ✓ | xem | xem | xem |
| Khách hàng, NCC | ✓ | ✓ | xem | ✓ | ✓ | xem |
| Lập phiếu nhập | ✓ | ✓ | ✓ | | | |
| Lập phiếu xuất | ✓ | ✓ | ✓ | ✓ | | |
| Hủy phiếu | ✓ | ✓ | | | | |
| Bảo hành | ✓ | ✓ | xem | xem | | ✓ |
| Xem công nợ | ✓ | ✓ | | ✓ | ✓ | |
| Lập phiếu thu/chi | ✓ | ✓ | | | ✓ | |
| Báo cáo, nhật ký, giá vốn | ✓ | ✓ | | | ✓ | |
| Quản lý người dùng | ✓ | | | | | |

Muốn đổi quyền của vai trò: sửa `ROLE_PERMS` trong `src/lib/auth.js`.

## Kiến trúc

```
Trình duyệt ──► Cloudflare Worker (Hono, HTML dựng phía máy chủ) ──► D1 (SQLite)
                 └─ public/ (CSS, JS form lập phiếu) phục vụ dạng tĩnh
```

- `src/index.js` – điểm vào, middleware đăng nhập, chống CSRF, xử lý lỗi
- `src/lib/services.js` – nghiệp vụ nhập/xuất/hủy phiếu, thu chi, công nợ
- `src/lib/auth.js` – vai trò, quyền, mật khẩu (PBKDF2), phiên đăng nhập
- `src/routes/*.js` – các trang
- `migrations/` – cấu trúc cơ sở dữ liệu D1
- `test/e2e.test.mjs` – kiểm thử toàn luồng

An toàn dữ liệu: mỗi nghiệp vụ ghi bằng một `db.batch()` (lỗi giữa chừng thì hoàn tác toàn bộ). Trigger và ràng buộc trong D1
chặn bán trùng một serial và chặn tồn kho âm, kể cả khi nhiều người thao tác cùng lúc.

## Chạy thử trên máy

Cần Node.js 20 trở lên.

```bash
npm install
npm run db:migrate:local     # tạo cơ sở dữ liệu D1 giả lập trên máy
npm run dev                  # mở http://localhost:8787
```

Cách nhanh trên Windows: bấm đúp `preview.bat` (hoặc chạy `npm run preview`), tự cài, tạo D1 giả lập và mở server tại http://localhost:8787.

Lần đầu mở trang, hệ thống yêu cầu tạo tài khoản quản trị.
Kiểm thử: để `npm run dev` chạy với cơ sở dữ liệu trống, mở terminal khác và chạy `npm test`.

## Triển khai lên Cloudflare

Đã cấu hình sẵn: worker tên `quanlyhanghoa`, cơ sở dữ liệu D1 `kho-hang-db` (id `19c19a41-e8f6-4a30-a405-2fefe48004ef`, vùng APAC)
đã được tạo và đã có đủ bảng. Cloudflare Workers Builds (nối với repo GitHub này) tự build và triển khai mỗi lần đẩy code lên `main`.

Sau khi triển khai xong, mở địa chỉ `https://quanlyhanghoa.<tên-tài-khoản>.workers.dev` và **tạo ngay tài khoản quản trị**
(người đầu tiên mở trang sẽ là quản trị).

Khi có file migration mới trong `migrations/`, áp dụng lên D1 thật bằng:
```bash
npx wrangler login
npm run db:migrate:remote
```
Hoặc đặt *Deploy command* trong Cloudflare (Workers & Pages → quanlyhanghoa → Settings → Build) thành
`npx wrangler d1 migrations apply kho-hang-db --remote && npx wrangler deploy` để tự áp dụng mỗi lần build.

Triển khai tay từ máy: `npm run deploy`.
Gắn tên miền riêng: Cloudflare Dashboard → Workers & Pages → quanlyhanghoa → Settings → Domains & Routes.

## Ứng dụng desktop (Electron)

Thư mục `desktop/` là ứng dụng Windows mở web app trong cửa sổ riêng (có menu in, phóng to, đổi máy chủ).
Lần đầu chạy, ứng dụng hỏi địa chỉ máy chủ (địa chỉ workers.dev ở trên, hoặc `http://localhost:8787` khi chạy thử).

```bash
cd desktop
npm install
npm start          # chạy thử
npm run dist       # tạo bộ cài và bản chạy ngay trong desktop/dist
```
GitHub Actions (`.github/workflows/desktop.yml`) cũng tự đóng gói khi bấm *Run workflow*, tải file ở mục Artifacts.

### Tự động triển khai bằng GitHub Actions (thay cho Workers Builds)

File `.github/workflows/deploy.yml` đã sẵn. Để bật:
1. Tạo API token tại Cloudflare → My Profile → API Tokens → *Edit Cloudflare Workers* (thêm quyền D1 Edit).
2. Trong GitHub repo → Settings → Secrets and variables → Actions:
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - Variables: `AUTO_DEPLOY` = `true`
3. Từ đó mỗi lần đẩy code lên nhánh `main`, GitHub tự cập nhật cơ sở dữ liệu và triển khai.

### Chi phí

- Gói Workers miễn phí: 100.000 lượt truy cập/ngày; D1 miễn phí: 5 GB, 5 triệu lượt đọc/ngày. Đủ cho 20 người dùng.
- Gói miễn phí giới hạn thời gian xử lý mỗi lượt truy cập rất ngắn. Nếu khi đăng nhập thỉnh thoảng gặp lỗi
  "exceeded CPU", nâng lên Workers Paid (5 USD/tháng).

### Sao lưu dữ liệu

D1 tự lưu lịch sử 30 ngày (Time Travel) và có thể khôi phục về thời điểm bất kỳ:
```bash
npx wrangler d1 time-travel restore kho-hang-db --timestamp=2026-12-01T10:00:00+07:00
```
Xuất bản sao ra file:
```bash
npx wrangler d1 export kho-hang-db --remote --output=backup.sql
```

## Hướng dẫn sử dụng nhanh

1. **Danh mục → Hàng hóa**: khai báo mã, tên, thời hạn bảo hành, có quản lý serial hay không (linh kiện lẻ như cáp, ốc thì bỏ chọn).
2. **Nhà cung cấp / Khách hàng**: khai báo đối tác (có thể thêm nhanh ngay khi lập phiếu).
3. **Lập phiếu nhập**: chọn NCC, chọn hàng, quét serial vào ô quét (mỗi lần Enter thêm 1 serial vào dòng đang chọn). Số lượng tự đếm theo serial.
4. **Lập phiếu xuất**: chọn khách, quét serial là hệ thống tự thêm đúng mặt hàng. Nhập số tiền khách trả, phần còn lại vào công nợ.
5. **Tra cứu serial**: quét serial khách mang đến để biết còn bảo hành không, bấm "Nhận bảo hành" để lập phiếu.
6. **Công nợ**: xem ai đang nợ, bấm vào để xem sổ chi tiết và lập phiếu thu/chi.

## Hạn chế của bản đầu (MVP)

- Một kho duy nhất (chưa có chuyển kho giữa nhiều chi nhánh).
- Khách trả lại hàng: hiện xử lý bằng cách hủy phiếu xuất; chưa có phiếu trả hàng một phần.
- Chưa nhập danh mục từ file Excel, chưa có hóa đơn điện tử.
