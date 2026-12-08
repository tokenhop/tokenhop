# Gia đình

Thiết lập cho gia đình cho phép mọi người trong nhà dùng chung một server tokenhop, trong khi mỗi người vẫn giữ đăng nhập provider riêng, API key riêng và giới hạn riêng.

Bạn cần bật users & teams trước. Xem [Bật users & teams](/vi/users/concepts#bật-users--teams) và sao lưu master key như mô tả trong [Bảo mật, khóa và sao lưu](/vi/users/security). Các thuật ngữ dùng bên dưới được giải thích trong [Khái niệm](/vi/users/concepts).

---

## Cách Mọi thứ Kết hợp

```text
Parent (owner)                Kid (user)
 ├─ personal workspace         ├─ personal workspace
 │   └─ own subscription       │   └─ own subscription
 └─ Default (shared)  ◄────────┘  member of Default
```

- **Mỗi người tự mang Subscription của mình.** Một subscription đã đăng nhập (Claude, ChatGPT/Codex, Copilot, v.v.) được kết nối bên trong **workspace cá nhân** của người đó và vẫn riêng tư với họ.
- **Mỗi người có API key riêng**, nên usage và giới hạn được theo dõi theo từng người.
- **Một người quản trị.** Owner (hoặc một admin) phê duyệt tài khoản, mời mọi người và đặt giới hạn.

Đừng dán đăng nhập subscription của người này vào tài khoản của người khác, và đừng chia sẻ một subscription qua tokenhop để tránh mua thêm một suất. Hầu hết provider cấm điều đó. Xem [Điều khoản provider](/vi/users/provider-terms).

---

## 1. Mời Từng Người

Owner mời mọi người vào workspace dùng chung **Default**.

1. Mở **Admin → Workspaces** và chọn **Default**.
2. Trong **Invitations**, chọn một **Role** (`Member` phù hợp với hầu hết mọi người) và tùy chọn nhập **Email** của người đó.
3. Chọn **Create invitation**, rồi **Copy link**. Liên kết chỉ hiển thị một lần và không thể khôi phục, nên hãy gửi ngay. tokenhop không gửi email.
4. Người đó mở liên kết, chọn **Create your account** (hoặc đăng nhập bằng SSO nếu bạn đã thiết lập, xem [SSO](/vi/users/sso)), rồi đăng nhập bình thường.

Liên kết mời chỉ dùng được một lần và hết hạn sau bảy ngày. Nếu lời mời được gắn với một địa chỉ email, người đó phải dùng địa chỉ đó. Thu hồi một liên kết chưa dùng từ cùng bảng điều khiển.

Mỗi tài khoản mới tự động có workspace cá nhân riêng.

Nếu ai đó đăng nhập bằng SSO mà không có lời mời, tài khoản bắt đầu ở trạng thái **Pending approval**. Phê duyệt nó trong **Admin → Users** (**Approve as user**).

---

## 2. Kết nối Subscription của Riêng Bạn

Mỗi người tự làm việc này, khi đã đăng nhập vào tài khoản của mình.

1. Dùng menu **Workspace** ở thanh bên và chọn workspace cá nhân của bạn (nó hiển thị `(personal)`).
2. Mở **Providers**, chọn một provider và đăng nhập, hoặc dán một API key.
3. Nếu bạn có thể quản lý nhiều hơn một workspace, hộp thoại kết nối sẽ hiển thị **Connect to workspace**. Kiểm tra rằng nó ghi workspace cá nhân của bạn.

Theo mặc định, đăng nhập subscription (OAuth) được kết nối vào workspace cá nhân và kết nối API key vào **Default**. Hộp thoại luôn ghi rõ đích, nên hãy kiểm tra trước khi lưu.

Không ai khác, kể cả owner và admin, có thể dùng một kết nối trong workspace cá nhân của bạn.

---

## 3. Lấy API Key của Riêng Bạn

Mỗi người tự tạo key của mình.

1. Mở **Endpoint & keys** và chọn **Create key**.
2. Đặt tên cho nó. Tùy chọn giới hạn những model hoặc combo nó có thể dùng, đặt **Spend limit (USD, optional)** với một **Spend window**, và chọn thời hạn.
3. Chọn **Create** và sao chép key từ banner. Nó chỉ hiển thị một lần.

Member tạo **user key**. Chúng ngừng hoạt động khi tài khoản của người đó bị vô hiệu hóa hoặc bị xóa, và **Remove member** chỉ thu hồi key của họ trong workspace đó (xem [Rời nhóm](/vi/users/teams#rời-nhóm-offboarding)). Xem [API key](/vi/users/concepts#api-key).

---

## 4. Thiết lập Công cụ với "Copy Config"

Các công cụ như Claude Code, Codex hay Cline chạy trên máy tính của bạn, không phải trên server tokenhop. **CLI tools** cung cấp cho bạn các cài đặt để dán vào đó.

1. Mở **CLI tools** và chọn công cụ của bạn.
2. Chọn hoặc nhập một model.
3. Cung cấp một key: dán key bạn đã có, hoặc chọn **Create my key** để tạo một key cá nhân trong workspace của bạn.
4. Chọn **Copy config** và dán kết quả vào cấu hình của công cụ trên máy bạn.

Key tạo bằng **Create my key** chỉ hiển thị trên trang đó và không được lưu. Hãy sao chép cấu hình trước khi rời trang hoặc làm mới. Cấu hình chứa key của bạn, nên hãy đối xử với nó như mật khẩu.

Nếu bạn đang dùng chính máy host tokenhop với vai trò owner hoặc admin, bạn sẽ thấy **Apply on this machine** thay vào đó. Member không có quyền truy cập host chỉ thấy **Copy config**. Các bước cho từng công cụ có trong các trang thuộc mục Integration, ví dụ [Claude Code](/vi/integration/claude-code).

---

## 5. Đặt Giới hạn cho Key của Trẻ em

Giới hạn được gọi là ngân sách (budget). Nâng hoặc gỡ một giới hạn cần instance owner hoặc admin, nên trẻ không thể gỡ mức trần mà cha mẹ đã đặt.

**Giới hạn mọi thứ một người dùng.** Giới hạn theo người là cách đơn giản nhất để giữ trẻ trong mức cho phép, vì nó vẫn áp dụng nếu trẻ tạo key mới:

1. Mở **Usage → Budgets**. Chỉ owner hoặc admin thấy đối tượng **User** bên dưới.
2. Trong **Budgets for**, chọn **User**, rồi chọn trẻ.
3. Chọn **Add budget**, đặt **Cost limit (USD)**, **Token limit** hoặc **Request limit**, chọn một **Window** (hằng ngày, hằng tuần, hằng tháng hoặc tổng), và lưu. Trường **Soft limit (%)** là tùy chọn và chỉ đưa ra cảnh báo.

Giới hạn bao trùm tất cả key của người đó. Đồng hồ đo cho biết còn lại bao nhiêu trong khoảng thời gian hiện tại.

**Giới hạn một key.** Khi tạo key, bạn có thể nhập **Spend limit** và khoảng thời gian ngay trong hộp thoại **Create API key**. Dùng cách này cho key bạn giao cho một ứng dụng hoặc một thiết bị.

**Những gì trẻ thấy.** Khi đạt giới hạn, request thất bại với HTTP `429` và một thông báo như `Budget exceeded at user level: …`. Các khoảng thời gian hằng ngày, hằng tuần và hằng tháng đặt lại theo ranh giới UTC, nên thời điểm đặt lại có thể không trùng nửa đêm giờ địa phương.

Ngân sách được kiểm tra trước khi mỗi request đi lên upstream, dùng chi phí ước tính (input cộng `max_tokens`) và được quyết toán theo chi phí thực sau đó. Mức vượt nhỏ nhưng không bằng không, nên ngân sách là một lan can bảo vệ, không phải cam kết về hóa đơn. Để có mức trần cứng, hãy đặt thêm giới hạn chi tiêu tại provider. Xem [Ngân sách](/vi/users/concepts#ngân-sách).

Mẹo: cho trẻ vai trò **Member** trong Default, không phải **Manager**. Manager có thể thay đổi thành viên, key và kết nối trong workspace đó.

---

## Khi Ai đó Rời khỏi Gia đình

Mở **Admin → Users**, chọn người đó, và chọn **Disable**. Các phiên của họ kết thúc và API key của họ bị thu hồi ngay lập tức. Kích hoạt lại tài khoản sau đó **không** khôi phục các key cũ, nên họ phải tạo key mới. **Delete user** xóa tài khoản và workspace cá nhân của nó. Chi tiết có trong [Nhóm: rời nhóm](/vi/users/teams#rời-nhóm-offboarding).

---

## Xem thêm

- [Khái niệm](/vi/users/concepts)
- [Nhóm](/vi/users/teams)
- [Bảo mật, khóa và sao lưu](/vi/users/security)
- [SSO](/vi/users/sso)
- [Điều khoản provider](/vi/users/provider-terms)
