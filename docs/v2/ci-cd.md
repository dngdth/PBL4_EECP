# CI/CD Strategy — Exam Environment Control Platform (EECP)

Tài liệu này mô tả pipeline **Continuous Integration (CI)** đang được triển khai tại
[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) và **đề xuất Continuous Delivery/Deployment (CD)**
phù hợp với kiến trúc và môi trường triển khai thực tế của EECP.

> **Trạng thái hiện tại:** Chỉ triển khai **CI** (kiểm tra tự động cho `push` và `pull_request`).
> **Chưa bật auto-deploy** vì chưa có cấu hình môi trường đích, secrets triển khai, chứng chỉ ký số và phê duyệt vận hành.

---

## 1. Continuous Integration (Đã triển khai)

Workflow `.github/workflows/ci.yml` chạy cho `push` và `pull_request` vào `main`, `dev` (và `workflow_dispatch`),
với `permissions: contents: read`, `concurrency` tự động hủy run cũ trên cùng ref, và không hardcode secrets.

| Job | Runner | Phạm vi kiểm tra |
|---|---|---|
| `python-lint` | `ubuntu-latest` | `uv lock --check`, `uv sync --all-packages --frozen`, `uv run ruff check .` |
| `python-tests-linux` | `ubuntu-latest` + `postgres:17-alpine` + `redis:7.4-alpine` | Chạy migration PostgreSQL 2 lần (fresh + idempotent), `require_schema()` + `health()`, toàn bộ unit tests (`apps/api/test/unit`) và integration tests (`apps/api/test/integration`) bao gồm Gateway WSS loopback, Agent vertical slice, RBAC, Screen pipeline và external PostgreSQL/Redis tests |
| `agent-windows-tests` | `windows-latest` | Xác nhận `uv sync --all-packages --frozen` (bao gồm `pywin32`), chạy toàn bộ unit tests trên Windows gồm Named Pipe IPC (`test_named_pipe_transport_windows.py`), Agent Client/Service split và Windows enforcement adapters |
| `web-frontend` | `ubuntu-latest` (Node 24) | `npm ci`, `npm run test` (`node:test` + `tsx`), `npm run lint` (`tsc --noEmit`), `npm run build` (`tsc -b && vite build`) trong `apps/web` |
| `docker-compose-check` | `ubuntu-latest` | Sinh `.env` + self-signed cert tạm thời tại runtime, kiểm tra `docker compose config --quiet` cho cả `compose.yaml` và `compose.yaml + compose.gateway-server.yaml --profile gateway`, kiểm tra cấu hình Nginx `backend-tls.conf` và `apps/web/nginx.conf`, build & smoke-test 3 Docker images (`eecp-api`, `eecp-gateway`, `eecp-web`) |

### Phạm vi CI không thay thế được

- Kiểm thử **Windows thực có quyền Administrator / `LocalSystem`** (SCM recovery, Windows Firewall thật, `hosts` thật,
  Named Pipe ACL thực, USB hardware, kill-Client persistence, multi-monitor/lock-screen capture) **không chạy trên
  GitHub-hosted runner** và vẫn cần thực hiện trên **Windows VM cô lập** theo `docs/v2/final-implementation-matrix.md`.

---

## 2. Đề xuất Continuous Delivery / Deployment (CD)

Kiến trúc triển khai thực tế của EECP gồm **2 nhóm hạ tầng khác nhau**, do đó CD cần tách biệt rõ luồng Server và luồng Máy trạm Windows:

```text
Git Tag / Release (vX.Y.Z)
  ├── [CD Phase A - Tự động sau khi CI xanh]
  │     ├── Build & Push immutable Docker images -> GHCR (api, gateway, web) theo tag + SHA
  │     └── Đóng gói Windows Agent release bundle (.zip + SHA256SUMS) -> GitHub Release
  │
  ├── [CD Phase B - Có phê duyệt thủ công qua GitHub Environment]
  │     ├── Staging / Lab Server (LAN self-hosted runner hoặc SSH qua bastion/VPN)
  │     └── Production Exam Server (bắt buộc Required Reviewers + ngoài khung giờ thi)
  │
  └── [CD Phase C - Phân phối máy trạm Windows ngoài khung giờ thi]
        └── Kéo bundle đã ký/xác thực checksum -> cài đặt qua scripts/windows/install-agent-service.ps1 (GPO/MDM/Ansible/WinRM)
```

### 2.1. Giai đoạn CD A — Build & Publish Release Artifacts (Đề xuất triển khai trước)

- **Trigger:** Tag ngữ nghĩa `v*.*.*` hoặc `workflow_dispatch` trên nhánh `main` sau khi toàn bộ job CI pass.
- **Server Containers (GHCR):**
  - Publish 3 image bất biến: `eecp-api`, `eecp-gateway`, `eecp-web` với tag `vX.Y.Z` và `sha-<shortsha>` (không phụ thuộc duy nhất vào `:latest`).
  - Có thể bổ sung `actions/attest-build-provenance` để gắn chứng thực nguồn gốc build.
- **Windows Agent Bundle:**
  - Đóng gói mã nguồn/wheel Agent (`agent/`, `contracts/`, `pyproject.toml`, `uv.lock`, `scripts/windows/`) kèm `SHA256SUMS.txt` lên GitHub Release.
  - Đánh dấu rõ **Unsigned** cho tới khi tổ chức có chứng chỉ Code Signing EV/OV lưu trong KMS/Secrets và ký binary/installer trong pipeline.

### 2.2. Giai đoạn CD B — Triển khai Server Stack có kiểm soát

Phù hợp với mô hình server đặt trong mạng LAN trường học/phòng thi (`compose.yaml` + `compose.gateway-server.yaml`):

1. **Mô hình kết nối khuyến nghị:**
   - Ưu tiên **Self-hosted GitHub Actions Runner** đặt trong mạng nội bộ (chỉ nhận job từ GitHub Environment có bảo vệ) để tránh mở cổng SSH ra Internet.
   - Nếu server có IP/VPN quản trị riêng: dùng SSH key chuyên biệt + OIDC/short-lived credentials lưu trong **GitHub Environment Secrets**, không lưu trong repo.
2. **Bảo vệ bằng GitHub Environments:**
   - `staging`: Required Reviewers (tối thiểu 1 maintainer), chỉ cho phép nhánh `dev` / `main`.
   - `production`: Required Reviewers (tối thiểu 1-2 người phê duyệt), chỉ cho phép nhánh `main` hoặc tag `v*.*.*`.
3. **Trình tự deploy an toàn trên Server:**
   1. **Active-Session Guard:** Kiểm tra API `/api/v1/sessions` (hoặc DB) để **chặn deploy** nếu đang có ca thi ở trạng thái `RUNNING` hoặc `DEPLOYING`.
   2. **Backup bắt buộc:** Chạy `pg_dump` lưu bản sao lưu PostgreSQL có timestamp; **tuyệt đối không xóa volume `gateway-buffer` và `screen-evidence`**.
   3. **Pull image cố định theo digest/tag** từ GHCR (thay cho `--build` trực tiếp trên server production).
   4. **Chạy migration:** Khởi chạy service `migrate` (`python -m app.infrastructure.persistence.migrate`) và kiểm tra thoát mã `0`.
   5. **Rolling/Controlled restart:** Cập nhật `api`, `web`, `local-gateway`, `gateway-backend-tls`.
   6. **Post-deploy verification:** Kiểm tra `/health` (PostgreSQL & Redis online), Web trả HTTP 200, Gateway kết nối thành công tới Backend WSS.

### 2.3. Giai đoạn CD C — Triển khai Máy trạm Windows (Agent Client & Service)

- **Không** dùng SSH/CI đẩy trực tiếp từ GitHub cloud vào 30 máy phòng thi.
- Quy trình đề xuất:
  1. Kiểm thử bản phát hành trên **Windows VM cô lập** theo checklist `docs/v2/final-implementation-matrix.md` (`validate-release.ps1`).
  2. Trong khung giờ bảo trì (không có ca thi), phân phối release bundle đã xác minh SHA-256 (và chữ ký số khi có) qua GPO / MDM / SCCM / WinRM nội bộ.
  3. Cập nhật bằng `scripts/windows/install-agent-service.ps1`, giữ nguyên cấu hình secrets cục bộ (`EECP_POLICY_VERIFICATION_KEY`, `EECP_COMMAND_VERIFICATION_KEY`, token từng máy, `ca.crt`).

### 2.4. Nguyên tắc Rollback

- **Server containers:** Chuyển compose về digest/tag phiên bản trước tương thích Protocol v2.
- **Database:** Migrations `0001`–`0004` không có auto-downgrade phá hủy dữ liệu; nếu bản cũ không tương thích schema mới, khôi phục từ bản `pg_dump` tạo ngay trước khi deploy.
- **Gateway SQLite buffer:** Giữ nguyên volume `gateway-buffer` để Gateway phiên bản trước tiếp tục flush event đang chờ.
- **Windows Agent:** Thực hiện `RESTORE_BASELINE` cho các ca thi đang hoạt động trước khi hạ cấp Agent Service.

---

## 3. Điều kiện tiên quyết trước khi kích hoạt CD

Trước khi thêm workflow `.github/workflows/cd.yml`, cần thống nhất và chuẩn bị:

1. **Branch Protection** trên GitHub cho `main` và `dev` (bắt buộc toàn bộ job trong `CI` pass trước khi merge).
2. **Môi trường đích** (IP/domain staging & production, chọn Self-hosted runner hay VPN/SSH, cấu hình reverse proxy TLS + CA tin cậy).
3. **Quản lý Secrets & Certificates** ngoài Git (GitHub Environments secrets, `.env` cục bộ trên server, rotation policy cho signing keys và per-agent/per-gateway credentials).
4. **Quy trình phê duyệt & cửa sổ bảo trì** (ai là Required Reviewer cho `staging`/`production`).
5. **Code Signing Certificate** (nếu muốn phát hành Windows Agent installer có chữ ký số).
