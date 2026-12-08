# Nhóm

Một nhóm dùng chung một server tokenhop thông qua một **workspace dùng chung**: các kết nối provider dùng chung, vai trò cho từng người, ngân sách theo từng thành viên, và một audit trail. Trang này trình bày cách thiết lập hằng ngày và những gì xảy ra khi ai đó rời đi.

Hãy bật users & teams trước và sao lưu master key: xem [Bật users & teams](/vi/users/concepts#bật-users--teams) và [Bảo mật, khóa và sao lưu](/vi/users/security). Về thuật ngữ, xem [Khái niệm](/vi/users/concepts). Với gia đình nhỏ, xem [Gia đình](/vi/users/households).

---

## Workspace Dùng chung

Khi users & teams được kích hoạt lần đầu, tokenhop tạo một workspace dùng chung tên **Default**, do instance owner sở hữu. Các kết nối, combo và alias hiện có của bạn đã nằm sẵn trong đó, và các API key cũ của bạn là service key ở đó. Hầu hết các nhóm chỉ cần dùng Default.

Hằng ngày, instance owner hoặc admin quản lý mọi người trong **Admin → Workspaces**. Chọn một workspace để xem **Members** và **Invitations** của nó.

- **Thêm người dùng hiện có:** trong **Members**, chọn người dùng, một vai trò và chọn **Add member**.
- **Mời người mới:** trong **Invitations**, chọn một **Role** (`Manager`, `Member` hoặc `Viewer`), tùy chọn nhập **Email**, chọn **Create invitation** và **Copy link**. Liên kết chỉ hiển thị một lần, hết hạn sau bảy ngày và chỉ dùng được một lần. tokenhop không gửi email, nên bạn tự gửi nó. Nếu bạn đặt email, người đó phải dùng địa chỉ đó.
- **Đổi vai trò hoặc gỡ ai đó:** dùng bộ chọn vai trò và nút gỡ trên dòng thành viên. Workspace luôn giữ ít nhất một manager đang hoạt động.
- **Ánh xạ nhóm từ identity provider:** xem [SSO](/vi/users/sso). Các membership được tạo theo cách đó do provider sở hữu và không được chỉnh sửa thủ công.

Từ terminal trên host, owner có thể làm điều tương tự với `tokenhop workspaces list`, `tokenhop workspaces members <workspaceId>`, `tokenhop workspaces add-member <workspaceId> <userId> --role manager|member|viewer` và `tokenhop workspaces remove-member <workspaceId> <userId>`. Các lệnh này cần users & teams đang bật và một server đang chạy.

Vai trò được giải thích trong [Khái niệm](/vi/users/concepts#membership-và-vai-trò-workspace). Tóm lại: manager điều hành workspace, member sử dụng nó và tạo key riêng, viewer chỉ xem usage.

---

## Thông tin Xác thực Dùng chung

Các nhóm chia sẻ quyền truy cập theo cách provider mong đợi: bằng **API key** hoặc thông tin xác thực **gói doanh nghiệp** (business plan), mỗi người một suất khi gói yêu cầu.

1. Chuyển sang workspace dùng chung bằng menu **Workspace** ở thanh bên.
2. Mở **Providers**, chọn provider và dán API key của tổ chức (hoặc đăng nhập bằng tài khoản doanh nghiệp).
3. Trong hộp thoại kết nối, kiểm tra **Connect to workspace** ghi đúng workspace dùng chung. Chỉ workspace manager mới thêm được kết nối.

Sau đó mọi người trong workspace (trừ viewer) đều có thể dùng kết nối đó, tùy theo vai trò và ngân sách của chính họ.

### Chia sẻ kết nối với workspace khác hoặc một người

Nếu một kết nối cần được dùng bên ngoài workspace sở hữu nó, hãy dùng một **grant**:

1. Trên **Providers**, chọn biểu tượng **Share** trên kết nối. Bạn phải quản lý workspace của kết nối đó.
2. Chọn **Share with**: **A workspace** hoặc **One member**.
3. Tùy chọn giới hạn model, đặt số request mỗi phút và số token mỗi phút, và thêm một **Budget limit** với một khoảng thời gian.
4. Chọn **Share**.

Người nhận thấy kết nối trong **Shared with you**. Đăng nhập subscription (ví dụ đăng nhập Claude hoặc ChatGPT cá nhân) không thể chia sẻ trừ khi owner hoặc admin bật **Allow sharing subscription connections** trong **Settings → Security & access** và chấp nhận cảnh báo điều khoản provider. Ưu tiên kết nối API key hoặc gói doanh nghiệp. Đọc [Điều khoản provider](/vi/users/provider-terms) trước.

### Key cho tự động hóa

Manager có thể tạo **service key** cho CI, bot và công cụ dùng chung: trong **Endpoint & keys**, chọn **Create key** và chọn **Service key** trong **Key owner**. Service key thuộc về workspace, nên nó vẫn hoạt động khi mọi người đến và đi. Member tạo user key của riêng mình.

---

## Ngân sách theo Thành viên

Ngân sách biến một thông tin xác thực dùng chung thành thứ bạn có thể phân bổ. Mở **Usage → Budgets** trong workspace.

- **Ngân sách workspace:** mức trần cho mọi thứ trong workspace.
- **Theo thành viên:** chọn **Add budget**, đặt **Scope** thành `membership`, chọn **Member**, và đặt **Cost limit (USD)**, **Token limit** và/hoặc **Request limit** với một **Window**.
- **Theo key và theo grant:** cùng hộp thoại đó áp dụng cho một API key hoặc một grant kết nối dùng chung.
- **Theo người dùng trên mọi workspace:** owner hoặc admin có thể chọn **User** trong **Budgets for** để giới hạn một người ở mọi nơi.

Một request phải vừa với mọi cấp (key, user, member, workspace, grant). Trước khi request đi lên upstream, tokenhop đặt trước chi phí ước tính của nó ở từng cấp; nếu bất kỳ cấp nào đã đầy, client nhận HTTP `429` với `budget_exceeded` nêu tên cấp đó. Ước tính được quyết toán theo chi phí thực sau đó, nên mức vượt nhỏ nhưng không bằng không. Ngân sách là một lan can bảo vệ, không phải cam kết về hóa đơn; để có mức trần cứng, hãy đặt thêm giới hạn chi tiêu tại provider. Chi tiết và quy tắc đặt lại có trong [Khái niệm](/vi/users/concepts#ngân-sách).

Manager có thể thêm và hạ ngân sách. Nâng hoặc gỡ một giới hạn cần instance owner hoặc admin. Ngân sách của một key không thể lớn hơn ngân sách workspace cho cùng khoảng thời gian.

---

## Audit Log

Trang **Audit log** (trong **Watch**) ghi lại ai đã thay đổi gì: thay đổi người dùng và thành viên, lời mời, API key, grant, ngân sách và các sự kiện tương tự. Nó hiển thị cho workspace manager và cho instance owner và admin, và hiển thị workspace bạn đang chọn.

- Cột: **Time**, **Actor**, **Action**, **Target**. Chọn một dòng để xem chi tiết trước/sau.
- Bộ lọc: **Action prefix**, **Actor user ID**, **Target type**, **From** và **To**.

Các mục audit không bao giờ chứa secret. Chỉ một tập trường an toàn cố định được lưu, và văn bản trông giống token bị che đi. Log chỉ ghi thêm (append-only); các mục không bị dashboard chỉnh sửa hay xóa bỏ.

Các thay đổi webhook ngân sách được ghi lại dưới dạng `budget.webhook.create`, `budget.webhook.update`, `budget.webhook.rotate` và `budget.webhook.delete`. Chúng lưu host đích và việc webhook có được bật hay không, không bao giờ lưu URL hay signing secret. Xem [Webhook ngân sách](/vi/users/concepts#webhook-ngân-sách).

---

## Rời Nhóm (Offboarding)

Mở **Admin → Users**, chọn người đó, và chọn thao tác phù hợp.

| Thao tác                                                      | Phiên                      | User API key của họ                                  | Kết nối và dữ liệu của họ                                                         |
| ------------------------------------------------------------- | -------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Disable**                                                   | Kết thúc ngay lập tức      | Bị thu hồi. **Kích hoạt lại không khôi phục chúng.** | Không có gì bị xóa. Tài khoản chỉ không thể đăng nhập hay dùng key.               |
| **Remove member** (trong danh sách **Members** của workspace) | Không đổi                  | Bị thu hồi **chỉ trong workspace đó**                | Những đóng góp dùng chung của họ vẫn ở lại workspace                              |
| **Delete user**                                               | Kết thúc                   | Bị xóa cùng tài khoản                                | **Workspace cá nhân và các kết nối của nó bị xóa**. Dữ liệu dùng chung vẫn ở lại. |
| **Sign out everywhere**                                       | Kết thúc trên mọi thiết bị | **Vẫn hoạt động**                                    | Không đổi                                                                         |

Những điều cần biết:

- **Service key vẫn tồn tại.** Các key do workspace sở hữu, không phải một người, vẫn hoạt động. Nếu người đó biết một service key, hãy xoay vòng nó: tạo key mới, cập nhật công cụ, xóa key cũ.
- **Kết nối dùng chung vẫn ở lại.** Các kết nối mà một người đã thêm vào workspace dùng chung thuộc về workspace. Sau khi người đó bị xóa, liên kết "created by" bị xóa nhưng kết nối vẫn hoạt động. Kết nối cá nhân không bao giờ tự rời khỏi workspace cá nhân của chúng, nên bất cứ thứ gì nhóm vẫn cần phải được [di chuyển](#di-chuyển-kết-nối-và-key-giữa-các-workspace) ra trước khi bạn xóa người đó.
- **Lịch sử usage vẫn ở lại**, không còn gắn với tài khoản đã bị gỡ.
- **Owner không thể bị vô hiệu hóa hay xóa.** Hãy chuyển quyền sở hữu trước (**Admin → Users → Transfer ownership**, hoặc `tokenhop users transfer-owner <id>`).
- **Quy tắc manager cuối cùng:** bạn không thể vô hiệu hóa, xóa hoặc gỡ manager duy nhất của một workspace dùng chung. Hãy thăng cấp người khác trước.
- **Người dùng SSO:** vô hiệu hóa hoặc xóa tài khoản trong **Admin → Users** cũng như trong identity provider của bạn, để tài khoản tokenhop và các key của nó được xử lý rõ ràng.
- **Mật khẩu tạm thời:** để bàn giao hoặc khôi phục một tài khoản, dùng **Set temporary password**. Nó chỉ hiển thị một lần và người đó phải đổi nó ở lần đăng nhập tiếp theo.

Từ terminal, owner có thể chạy `tokenhop users disable <id>`, `tokenhop users enable <id>`, `tokenhop keys list` và `tokenhop keys revoke <id>`.

---

## Di chuyển Kết nối và Key giữa các Workspace

Bạn có thể di chuyển các mục từ workspace này sang workspace khác thay vì tạo lại chúng. Cách dùng điển hình: đưa một kết nối từ workspace cá nhân của ai đó vào workspace của nhóm, hoặc giao một key cho workspace khác.

Bạn có thể di chuyển kết nối provider, provider node, combo, alias, custom model, mục disabled-model và API key. Tìm **Move to workspace** trên mục đó (trên dòng kết nối hoặc key, hoặc trên một combo).

1. Chọn **Move to workspace**, rồi chọn đích trong **Move to**.
2. tokenhop hiển thị bản xem trước. Các xung đột (một combo trùng tên, một tài khoản mà đích đã có, và tương tự) sẽ **chặn** việc di chuyển: đổi tên thứ gì đó hoặc di chuyển ít mục hơn rồi xem trước lại.
3. Các cảnh báo cần bạn xác nhận (**I understand these changes**), sau đó chọn **Move** (hoặc **Move and apply changes**).

Quy tắc và tác động:

- **Bạn phải là thành viên đang hoạt động của cả hai workspace** và có quyền quản lý loại mục đó ở cả hai: kết nối và node cần quyền quản lý kết nối, combo và alias cần quyền quản lý combo, API key cần quyền quản lý key. Tư cách instance admin không bỏ qua được điều này. Để một manager của workspace nhóm di chuyển kết nối cá nhân của ai đó, chính người đó phải tự di chuyển.
- **Tất cả hoặc không gì cả.** Nếu có gì thất bại, không có gì được di chuyển.
- **Thông tin xác thực được mã hóa lại** cho workspace đích và không bao giờ được hiển thị.
- **Các grant đang hoạt động trên kết nối được di chuyển sẽ bị thu hồi.** Chia sẻ lại từ workspace mới nếu cần.
- **Đăng nhập subscription được di chuyển vào workspace dùng chung** sẽ hiển thị cảnh báo điều khoản provider. Xem [Điều khoản provider](/vi/users/provider-terms).
- Một **provider node** chỉ có thể di chuyển cùng với mọi kết nối dùng nó. Nếu bỏ lại một trong hai, việc di chuyển bị chặn; hãy chọn node và tất cả kết nối của nó trong cùng một lần di chuyển.
- Một **combo** trỏ tới các mục bị bỏ lại sẽ tạo ra cảnh báo. Hãy di chuyển cả các mục được tham chiếu nếu chúng cần đi theo.
- **API key giữ nguyên danh tính.** Giá trị key không thay đổi, và ngân sách của key di chuyển cùng nó. Mức trần ngân sách của workspace đích vẫn áp dụng.
- **Lịch sử usage vẫn ở lại** trong workspace nơi nó phát sinh.

---

## Xem thêm

- [Khái niệm](/vi/users/concepts)
- [Gia đình](/vi/users/households)
- [Bảo mật, khóa và sao lưu](/vi/users/security)
- [SSO](/vi/users/sso)
- [Điều khoản provider](/vi/users/provider-terms)
