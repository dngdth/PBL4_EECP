# Chạy lại EECP: một Server và hai Client

Áp dụng cho ba máy đã cài đặt và chạy thành công. Dùng Docker trên Server,
Windows Service + Agent Client trên hai máy trạm. Không cần cài lại Service,
tạo lại token, tạo CA mới hoặc tạo lại database mỗi lần bật máy.

## Chuẩn bị một lần

Hai Client cần có hai script mới trong thư mục code:

- `scripts/windows/set-client-server.ps1`
- `scripts/windows/start-lan-client.ps1`

Có thể giải nén `local-secrets/lan-restart-tools.zip` từ Server vào thư mục gốc
code của mỗi Client. Đây là gói script công khai, không chứa key hay token.

Giữ nguyên các file hiện có:

- Server: `.env`, `local-secrets/ca.crt`, `ca.key`, `gateway.crt`, `gateway.key`
  và các Docker volume dữ liệu.
- AGT-001: credential `AGT-001.gateway-token`, CA và Service đã cài.
- AGT-002: credential `AGT-002.gateway-token`, CA và Service đã cài.

Client launcher tìm token trong thư mục gốc code, `local-secrets`, hoặc
`EECP-AGT-001` / `EECP-AGT-002`. CA cũng có thể nằm tại vị trí đã cài
`C:\ProgramData\EECP\certs\ca.crt`. Có thể chỉ định đường dẫn bằng
`-TokenFile` và `-CaFile` nếu đang lưu ở nơi khác.

## Trước khi tắt máy

1. Kết thúc ca thi trên Dashboard, xác nhận cả hai máy đã ACK khôi phục.
   Trạng thái ONLINE riêng lẻ chưa chứng minh đã hoàn nguyên policy.
2. Nhấn Ctrl+C trong terminal Agent Client trên mỗi máy.
3. Trên Server, dừng stack rồi tắt máy bình thường:

```powershell
cd F:\github\PBL4_EECP
docker compose -f compose.yaml -f compose.gateway-server.yaml --profile gateway stop
```

`stop` giữ nguyên database và các volume. Không dùng `down -v` cho việc tắt máy.

## Mỗi lần chạy lại, kể cả đổi Wi-Fi

Ba máy cần có đường mạng LAN tới nhau. Cách đơn giản là cùng một Wi-Fi/router.
Nếu mạng chặn kết nối giữa các thiết bị, mở Firewall trên Windows chưa đủ.

### 1. Lấy IPv4 hiện tại của từng Client

Chạy trên cả hai Client, ghi riêng IP tương ứng AGT-001 và AGT-002:

```powershell
Get-NetIPConfiguration |
    Where-Object { $_.IPv4DefaultGateway } |
    Select-Object InterfaceAlias,
        @{Name='IPv4';Expression={$_.IPv4Address.IPAddress}}
```

### 2. Chạy Server bằng PowerShell Administrator

Mở Docker Desktop, chờ engine sẵn sàng. Chạy script với **hai IP Client hiện tại**.
Ví dụ bên dưới dùng địa chỉ của lần chạy đã xác nhận, cần thay nếu IP đã đổi:

```powershell
cd F:\github\PBL4_EECP
.\scripts\windows\start-lan-server.ps1 -ClientIPs '10.10.59.51','10.10.59.115'
```

Script tự chọn IPv4 của Server từ card mạng có default gateway. Nếu có nhiều
card mạng/VPN, chọn rõ bằng `-ServerIP`:

```powershell
.\scripts\windows\start-lan-server.ps1 -ServerIP '10.10.59.119' -ClientIPs '10.10.59.51','10.10.59.115'
```

Script cập nhật chứng chỉ Gateway nếu IP chưa có trong SAN hoặc chứng chỉ sắp
hết hạn, giữ CA gốc, cập nhật rule Firewall chỉ cho hai IP Client, khởi động
Docker và kiểm tra Backend cùng TLS/uplink Gateway. Token và signing key được giữ.

Ghi lại dòng `Server IP` và `Dashboard` được in ra. Dùng IP này trong các bước
Client. Thêm `-Build` khi code hoặc dependency đã thay đổi; chạy lại thông thường
không cần build mỗi lần.

### 3. AGT-001: cập nhật Service bằng PowerShell Administrator

```powershell
cd D:\SEM5\PBL4_EECP
.\scripts\windows\set-client-server.ps1 -AgentId AGT-001 -ServerIP '10.10.59.119'
```

Thay IP ví dụ bằng IP Server vừa in. Script chỉ cập nhật địa chỉ Gateway trong
`C:\ProgramData\EECP\service.env`, giữ ID/key/các đường dẫn trạng thái. Service
được restart nếu địa chỉ thay đổi, hoặc được start nếu đang dừng.

### 4. AGT-001: chạy Client trong PowerShell thường

```powershell
cd D:\SEM5\PBL4_EECP
.\scripts\windows\start-lan-client.ps1 -AgentId AGT-001 -ServerIP '10.10.59.119'
```

Giữ terminal chạy. Script tự nạp token/CA của AGT-001, kiểm tra TLS và chạy Agent.

### 5. AGT-002: cập nhật Service bằng PowerShell Administrator

```powershell
cd D:\EECP
.\scripts\windows\set-client-server.ps1 -AgentId AGT-002 -ServerIP '10.10.59.119'
```

### 6. AGT-002: chạy Client trong PowerShell thường

```powershell
cd D:\EECP
.\scripts\windows\start-lan-client.ps1 -AgentId AGT-002 -ServerIP '10.10.59.119'
```

Giữ terminal chạy. Cả Service và Client của mỗi máy phải dùng cùng IP Server.
Nếu thư mục code đã di chuyển, thay lệnh `cd` bằng đường dẫn thực tế; Service
cài bằng Python trong thư mục cũ có thể cần sửa lại cài đặt đường dẫn riêng.

### 7. Kiểm tra trên Dashboard

Mở `http://<IP_SERVER_HIEN_TAI>:3000/workstations`, đăng nhập tài khoản `examiner`
(quyền ADMIN) bằng mật khẩu đã đặt, xác nhận cả AGT-001 và AGT-002 ONLINE rồi
mới tạo phiên thi. Dùng URL mà script Server in ra để vào đúng stack Docker.

## Kiểm tra và xem log

Script hỗ trợ `-CheckOnly` để chạy preflight mà không khởi động lại các container,
Service hoặc Agent. Với Client, bước này kiểm tra file/TLS/import; không xác nhận
credential được Gateway chấp nhận hay Service đã ACK thực thi.

```powershell
.\scripts\windows\start-lan-server.ps1 -ClientIPs '10.10.59.51','10.10.59.115' -CheckOnly
.\scripts\windows\start-lan-client.ps1 -AgentId AGT-002 -ServerIP '10.10.59.119' -CheckOnly
```

Trên Server, chọn một lệnh xem log tương ứng:

```powershell
docker compose -f compose.yaml -f compose.gateway-server.yaml --profile gateway logs -f --tail 100 api
```

```powershell
docker compose -f compose.yaml -f compose.gateway-server.yaml --profile gateway logs -f --tail 100 local-gateway
```

Khi báo lỗi, gửi log mới và hai Agent ID; không cần gửi nội dung token/key.
Chỉ sao chép lệnh trong khối code, không dán dấu nhắc `PS ...>` hoặc log lỗi.
