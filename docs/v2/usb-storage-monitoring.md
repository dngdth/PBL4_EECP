# Phát hiện thiết bị lưu trữ USB trong phiên thi

Chặn lưu trữ USB nhằm hạn chế mang tài liệu/đáp án hoặc phần mềm ngoài vào máy,
chép dữ liệu thi ra ngoài và nguy cơ đưa mã độc vào môi trường thi. Bật/tắt theo
quy định từng ca; nếu bài thi cần USB, giám thị có thể chọn cho phép.
Phạm vi là **thiết bị lưu trữ USB**, không phải mọi thiết bị dùng cổng USB.
Chuột, bàn phím, webcam và USB audio không được coi là USB lưu trữ.

## Phát hiện và thông báo

- Windows Service truy vấn `Win32_PnPEntity` với `Present = TRUE` trong mỗi vòng
  maintenance (mặc định 5 giây, cộng thời gian các tác vụ bảo trì). Chỉ lấy USB
  interface dùng USBSTOR/UASPStor hoặc có compatible/hardware ID lớp USB `08`.
  Theo dõi interface thay vì ký tự ổ đĩa để có thể nhận biết thiết bị khi driver
  lưu trữ bị vô hiệu hóa; disk child không tạo thêm sự kiện trùng cho cùng interface.
- Thiết bị xuất hiện: `DEVICE_EVENT / USB_STORAGE / DETECTED`, mức WARNING khi
  policy cấm USB; INFO nếu policy cho phép. Có tên/ID thiết bị, thời gian, máy
  trạm, phiên thi và policy hash. Thiết bị đã cắm sẵn được ghi `INITIAL_INVENTORY`,
  không mô tả thành một lần cắm mới. Đổi allow/deny khi USB vẫn đang cắm được
  ghi `POLICY_CHANGED`.
- Thiết bị biến mất: `REMOVED / INFO`; cắm lại tạo sự kiện mới. Không gửi lại
  liên tục khi USB vẫn hiện diện. Snapshot và sự kiện được commit chung trong
  Service security journal, tránh gửi trùng khi Service restart và tránh mất
  sự kiện do journal đầy. Đọc inventory lỗi không được xem là đã rút hết USB.
- Sự kiện đi qua luồng journal → Named Pipe có xác thực → Client spool → Gateway
  → Backend → Dashboard. Service vẫn ghi cục bộ khi Client/mạng gián đoạn.
  USB bị cấm xuất hiện sẽ tạo incident theo máy, gộp nếu incident USB còn mở;
  cho phép USB hoặc rút USB chỉ ghi nhật ký.
- Vị trí xem theo máy: mở máy trạm → tab **Bằng chứng** → khung **USB lưu trữ**
  ngay phía trên ảnh màn hình. Khung đọc riêng DEVICE_EVENT của đúng máy/ca thi,
  tự làm mới mỗi 5 giây khi tab đang mở và vẫn hiển thị sự kiện không có ảnh.
  Sau khi khôi phục policy, USB cắm mới không được tự gán vào lịch sử ca đã kết thúc.
- Ngay sau APPLY_POLICY, sự kiện USB có source Service và hash/policy khớp với
  policy đang gán được nhận trong giai đoạn chuẩn bị. Sự kiện không tự xác nhận
  ACK hay chuyển máy sang READY. Các loại telemetry khác giữ điều kiện RUNNING.
- Không đọc được inventory sẽ ghi `USB_MONITOR / QUERY_FAILED` một lần theo lỗi;
  khi đọc được lại ghi `RECOVERED`. Bảo trì enforcement vẫn chạy độc lập.

## Giới hạn cần hiểu đúng

Phát hiện kết nối **không chứng minh đã đọc/ghi hay sao chép file**, và không chứng
minh Windows đã chặn được mọi truy cập; payload có `access_verified=false`.
Sensor chỉ đọc metadata PnP, không đọc tên/nội dung file của USB.
Polling có thể bỏ lỡ một lần cắm-rút hoàn toàn giữa hai lần lấy inventory.
Snapshot qua restart tránh báo lại thiết bị vẫn cắm, nhưng không thể thấy việc
rút rồi cắm lại cùng thiết bị hoàn toàn trong lúc Service dừng.

Enforcement hiện có đặt `USBSTOR\Start=4`, phục hồi giá trị cũ sau phiên thi.
Đây không phải cơ chế DLP giám sát file. Không cam kết khóa đầy đủ thiết bị đã
mount sẵn, đường truyền UASP, MTP/điện thoại, USB network hoặc thiết bị HID giả mạo;
phát hiện UASP không đồng nghĩa USBSTOR đã chặn được UASP. Cần kiểm thử phần cứng
trên đúng phiên bản Windows và bổ sung policy thiết bị Windows nếu cần phạm vi đó.

Tham khảo: [Win32_PnPEntity](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-pnpentity),
[Microsoft: các lớp và driver USB](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/supported-usb-classes).

## Kiểm tra trên hai máy Client

Kênh security-event IPC phải được cấu hình cho đúng tài khoản Windows chạy Client.
Nếu thiếu kênh này, Client sẽ ghi cảnh báo `USB storage alerts unavailable`;
Service vẫn chặn/ghi cục bộ nhưng chưa chuyển được thông báo lên Dashboard.
Trong PowerShell Administrator trên từng Client, kiểm tra:

```powershell
.\scripts\windows\setup-security-event-ipc.ps1 -Action Status
```

Nếu chưa cấu hình, dùng `-Action Install -AgentUser '<tai-khoan-chay-Client>'`,
rồi restart cả Service và Client. Không cài lại mỗi lần chạy: Install sinh token
mới và các process đang chạy chỉ nhận token mới sau restart.

1. Cập nhật Agent Service và Client cùng bản code mới; restart Service để nạp sensor.
2. Áp dụng policy cấm USB, cắm một USB lưu trữ, chờ ít nhất một vòng maintenance.
   Dashboard phải hiện cảnh báo USB, đúng máy và tên thiết bị. Không yêu cầu USB
   phải có ký tự ổ đĩa mới được phát hiện.
3. Giữ USB cắm qua nhiều vòng: không thêm cảnh báo lặp. Rút USB: một log INFO.
   Cắm lại: một cảnh báo mới. USB đã cắm trước khi áp dụng policy phải được ghi nhận.
4. Thử lại với policy cho phép USB: chỉ INFO, không tạo incident vi phạm.
   Cắm chuột/bàn phím USB không tạo sự kiện USB_STORAGE.
5. Thử Client/mạng ngắt trong lúc Service vẫn chạy: sự kiện phải được giữ cục bộ
   và gửi khi kết nối trở lại, theo giới hạn tiếp nhận sự kiện muộn hiện có.

Các test tự động dùng inventory giả lập và cmdlet giả, kiểm tra journal/IPC/API/UI;
không thay đổi registry, không khóa thiết bị USB thật. Kiểm thử phần cứng ở trên
vẫn cần thực hiện trên máy Client trước khi xác nhận hoạt động thực tế.
