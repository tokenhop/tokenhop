# 🏠 Triển khai Localhost

Chạy tokenhop trên máy cá nhân để phát triển và dùng cá nhân.

---

## 📦 Cài đặt

Cài đặt tokenhop toàn cục qua npm:

```bash
npm install -g tokenhop
```

**Yêu cầu:**

- Node.js 20 trở lên
- npm 9 trở lên

---

## 🚀 Khởi động Server

Khởi động tokenhop với một lệnh duy nhất:

```bash
tokenhop
```

Dashboard sẽ tự động mở trong trình duyệt tại `http://localhost:3000`

**Cấu hình mặc định:**

- **Dashboard**: `http://localhost:3000`
- **API Endpoint**: `http://localhost:20128/v1`
- **Data Directory**: `~/.tokenhop`

---

## 🔧 Cấu hình

### Custom Data Directory

Đặt thư mục data tùy chỉnh qua biến môi trường:

```bash
DATA_DIR=/path/to/data tokenhop
```

### Custom Port

Port API (20128) và port dashboard (3000) được cấu hình trong application. Để đổi, bạn cần sửa source code hoặc dùng biến môi trường nếu được hỗ trợ.

---

## 🛑 Dừng Server

Nhấn `Ctrl+C` trong terminal đang chạy tokenhop.

```bash
# In the terminal running tokenhop
^C  # Press Ctrl+C
```

Server sẽ shutdown an toàn và lưu mọi dữ liệu.

---

## 🔄 Khởi động lại Server

Chỉ cần chạy lệnh start lại:

```bash
tokenhop
```

Mọi cấu hình, API keys và combos được giữ lại trong thư mục data.

---

## 📊 Cập nhật tokenhop

Cập nhật phiên bản mới nhất:

```bash
npm update -g tokenhop
```

Kiểm tra version hiện tại:

```bash
npm list -g tokenhop
```

---

## 🔍 Troubleshooting

### Port đã được dùng

Nếu port 20128 hoặc 3000 đã được dùng:

```bash
# Find process using the port (macOS/Linux)
lsof -i :20128
lsof -i :3000

# Kill the process
kill -9 <PID>
```

### Lỗi Permission

Nếu gặp lỗi permission khi cài đặt:

```bash
# Use sudo (not recommended)
sudo npm install -g tokenhop

# Or fix npm permissions (recommended)
mkdir ~/.npm-global
npm config set prefix '~/.npm-global'
echo 'export PATH=~/.npm-global/bin:$PATH' >> ~/.bashrc
source ~/.bashrc
```

### Vấn đề Data Directory

Nếu thư mục data không truy cập được:

```bash
# Check permissions
ls -la ~/.tokenhop

# Fix permissions
chmod 755 ~/.tokenhop
```

---

## 📁 Cấu trúc Data Directory

```
~/.tokenhop/
├── db/
│   ├── data.sqlite   # Cơ sở dữ liệu chính: nhà cung cấp, combo, cài đặt, mức sử dụng, nhật ký yêu cầu
│   └── backups/      # Bản sao lưu tự động trước khi di chuyển, nhập và đổi khóa
├── keys/master       # Khóa chính cho thông tin xác thực đã mã hóa (khi bật người dùng và nhóm)
├── mitm/             # CA gốc và chứng chỉ MITM
└── logs/             # Nhật ký MITM
```

**Backup Data:**

```bash
# Dừng tokenhop trước: SQLite giữ các lần ghi gần đây trong data.sqlite-wal
# Backup
cp -r ~/.tokenhop ~/.tokenhop.backup

# Restore
cp -r ~/.tokenhop.backup ~/.tokenhop
```

---

## 🔗 Bước tiếp theo

- [Kết nối Providers](/providers/subscription.md)
- [Tạo Combos](/features/combos.md)
- [Tích hợp với CLI Tools](/integration/other-tools.md)
