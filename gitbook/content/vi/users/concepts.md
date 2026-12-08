# Users & Teams: Khái niệm

tokenhop có thể chạy như một gateway một người dùng, đây là chế độ khởi đầu, hoặc như một gateway nhiều người dùng cho một gia đình hay một nhóm nhỏ. Trang này giải thích các thuật ngữ: người dùng, vai trò, workspace, membership, API key, grant và ngân sách (budget).

Bước tiếp theo: [Gia đình](/vi/users/households), [Nhóm](/vi/users/teams), [Bảo mật, khóa và sao lưu](/vi/users/security), [SSO](/vi/users/sso), [Điều khoản provider](/vi/users/provider-terms).

---

## Bật Users & Teams

Công tắc **users & teams** có từ v1.1.0 và **tắt theo mặc định**. Khi tắt, tokenhop hoạt động như bản cài đặt một người dùng và không trang hay API nào được mô tả trong phần này tồn tại (chúng trả về 404). Ngoại lệ: **Usage → Budgets** vẫn hoạt động khi tắt, cho ngân sách workspace và ngân sách API key (xem [Ngân sách](#ngân-sách)).

Để bật:

1. **Sao lưu master key trước.** Bật công tắc sẽ kích hoạt mã hóa thông tin xác thực và lưu trữ API key dạng băm. Đọc [Bảo mật, khóa và sao lưu](/vi/users/security).
2. Bật theo một trong hai cách:
   - **Dashboard:** với vai trò owner hoặc instance admin, mở **Settings → Instance** và bật **Users & teams**. tokenhop yêu cầu bạn xác nhận và liệt kê những gì sẽ thay đổi.
   - **Biến môi trường:** đặt `TOKENHOP_MULTI_USER=on`. Biến này ghi đè dashboard. Khi biến được đặt, nút bật/tắt trên dashboard bị khóa và hiển thị "Set by TOKENHOP_MULTI_USER".
3. **Khởi động lại tokenhop lần đầu.** Lần kích hoạt đầu tiên sẽ sao lưu dữ liệu, băm API key và mã hóa thông tin xác thực, và việc này chỉ diễn ra lúc khởi động. Cho đến khi bạn khởi động lại, nút bật/tắt cho biết đang chờ khởi động lại và tokenhop vẫn ở chế độ một người dùng.

Giá trị hợp lệ cho biến là `on` và `off`. Bất kỳ giá trị nào khác sẽ khiến tokenhop dừng lúc khởi động.

Sau lần kích hoạt đầu tiên, nút bật/tắt trên dashboard có hiệu lực ngay, không cần khởi động lại. Tắt users & teams **không bao giờ** xóa gì cả. Người dùng, workspace và membership được giữ lại, và chúng quay lại khi bạn bật lại. Khi tắt, chỉ owner và instance admin mới dùng được dashboard. Phiên của những người dùng khác ngừng hoạt động, nên dashboard sẽ cảnh báo khi có nhiều hơn một người dùng hoặc có workspace dùng chung. API key vẫn ở dạng băm và thông tin xác thực vẫn được mã hóa.

Export/import cấu hình và khôi phục bản sao lưu không bao giờ thay đổi công tắc. Nó chỉ thay đổi qua nút bật/tắt trên dashboard hoặc biến môi trường.

Ở lần kích hoạt đầu tiên, tokenhop tạo:

- một tài khoản **owner** từ mật khẩu admin hiện có của bạn (username `owner`),
- một workspace cá nhân cho owner, và
- một workspace dùng chung tên **Default**, do owner sở hữu. Các kết nối provider, combo và alias hiện có được chuyển vào đó. Các API key hiện có trở thành **service key** trong Default, nên client của bạn vẫn hoạt động mà không cần thay đổi.

Sau đó trang đăng nhập yêu cầu **Email or username** cùng mật khẩu. Ghi chú nâng cấp đầy đủ có trong [Nâng cấp](/vi/upgrading).

---

## Tổng quan Mô hình

```text
instance (one tokenhop server)
 ├─ users ............ owner | admin | user | pending
 │   └─ personal workspace (one per user, only that user is a member)
 └─ shared workspaces  (for example "Default")
     ├─ memberships ... owner | manager | member | viewer
     ├─ connections ... provider accounts and API keys
     ├─ combos, aliases, custom models
     ├─ API keys ...... user keys and service keys
     └─ budgets ....... workspace, member, key, grant (and user)

request:  API key ─► workspace ─► that workspace's connections (+ grants)
                       │
                       └─ budget check at key → user → member → workspace → grant
```

Mỗi kết nối provider, combo và API key thuộc về đúng một workspace. Một key chỉ có thể dùng các kết nối của workspace của chính nó, cộng với các kết nối đã được chia sẻ rõ ràng với nó qua một grant.

---

## Người dùng và Vai trò Instance

Một **người dùng** (user) là một người có tài khoản. Người dùng có thể đăng nhập bằng mật khẩu, bằng SSO, hoặc cả hai. Vai trò instance quyết định người dùng có thể làm gì trên toàn bộ instance.

| Vai trò              | Có thể làm gì                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Owner**            | Mọi việc admin làm được, cộng thêm chuyển quyền sở hữu và xoay vòng master key. Chỉ có đúng một owner.                                                                                                 |
| **Admin**            | Quản lý người dùng, workspace dùng chung, SSO và cài đặt instance, thực hiện các thao tác trên host, nâng ngân sách và đọc audit log. Admin quản lý; họ không dùng các kết nối cá nhân của người khác. |
| **User**             | Làm việc trong các workspace của chính mình. Đây là vai trò thông thường.                                                                                                                              |
| **Pending approval** | Đã đăng nhập nhưng không làm được gì cho đến khi owner hoặc admin phê duyệt tài khoản. Các lượt đăng nhập SSO mới mặc định rơi vào đây.                                                                |

Chỉ owner mới có thể thăng cấp ai đó lên admin hoặc hạ cấp một admin. Tài khoản owner không thể bị vô hiệu hóa hay xóa; hãy chuyển quyền sở hữu trước. Người dùng được quản lý trong **Admin → Users**.

Vai trò instance và vai trò workspace là riêng biệt. Là admin không khiến bạn trở thành thành viên của workspace của bất kỳ ai.

---

## Workspace

Workspace là nơi chứa kết nối, combo, key và ngân sách.

| Loại         | Ai ở trong đó                           | Cách dùng điển hình                                                |
| ------------ | --------------------------------------- | ------------------------------------------------------------------ |
| **Personal** | Chỉ chủ sở hữu. Mỗi người dùng một cái. | Subscription của riêng bạn và key của riêng bạn.                   |
| **Shared**   | Những người bạn thêm hoặc mời.          | Một gia đình hoặc một nhóm. Workspace đầu tiên có tên **Default**. |

Workspace cá nhân được tạo tự động cho mỗi người dùng và được đặt theo tên người đó. Bạn chuyển giữa các workspace bằng menu **Workspace** ở thanh bên. Các mục cá nhân hiển thị `(personal)` sau tên.

Admin không thể dùng các kết nối trong workspace cá nhân của người khác hay đọc secret của họ. Các đăng nhập subscription được kết nối ở đó vẫn riêng tư với chủ sở hữu, trừ khi chủ sở hữu hoặc một admin chủ động chia sẻ (xem [Điều khoản provider](/vi/users/provider-terms)).

---

## Membership và Vai trò Workspace

Một **membership** đưa một người dùng vào một workspace dùng chung với một vai trò.

| Vai trò     | Có thể làm trong workspace đó                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Owner**   | Quyền giống manager. Manager không thể thay đổi hay gỡ owner.                                                                          |
| **Manager** | Quản lý thành viên, kết nối, grant, API key, combo và tùy chọn. Đọc audit log. Thêm hoặc hạ ngân sách. Dùng các kết nối của workspace. |
| **Member**  | Dùng các kết nối của workspace, tạo API key của riêng mình, xem usage và ngân sách.                                                    |
| **Viewer**  | Chỉ xem usage và ngân sách. Không thể dùng kết nối hay tạo key.                                                                        |

Lời mời có thể cấp `manager`, `member` hoặc `viewer`. Cấp `manager` cần một workspace owner hoặc một instance admin. Workspace dùng chung luôn giữ ít nhất một manager đang hoạt động: các thay đổi khiến manager cuối cùng bị gỡ sẽ bị từ chối.

Nếu ánh xạ nhóm SSO đã tạo một membership, identity provider sở hữu membership đó và dashboard sẽ không cho chỉnh sửa thủ công. Xem [SSO](/vi/users/sso).

---

## API Key

Gateway API key là thứ các công cụ của bạn gửi làm bearer token. Quản lý chúng trong **Endpoint & keys**.

- **Định dạng:** key mới có dạng `th_` theo sau là 32 ký tự ngẫu nhiên.
- **Chỉ hiển thị một lần:** khi bạn tạo key, tokenhop hiển thị nó một lần trong một banner ("Copy it now, it won't be shown again") với nút **Copy key**. Sau đó chỉ một **tiền tố** được lưu và hiển thị, chẳng hạn `th_AbCdEfG…WxYz`. tokenhop không thể hiển thị lại key đầy đủ, nên hãy tạo key mới nếu bạn làm mất.
- **Lưu trữ dạng băm:** server giữ một giá trị băm có khóa, không giữ key. Mất master key khiến việc xác thực key là không thể, vì vậy bạn nên sao lưu nó. Xem [Bảo mật](/vi/users/security).
- **Key cũ (legacy):** các key có từ trước users & teams vẫn hoạt động. Chúng mang nhãn **Legacy** và lời nhắc xoay vòng: tạo key mới và xóa key cũ.

### User key và service key

| Loại        | Chủ sở hữu                        | Khi người đó bị gỡ                                                 |
| ----------- | --------------------------------- | ------------------------------------------------------------------ |
| **User**    | Một người                         | **Mất hiệu lực theo họ** (xem bên dưới)                            |
| **Service** | Workspace, không thuộc người dùng | **Vẫn tồn tại** khi thành viên thay đổi. Chỉ manager mới tạo được. |

Trong hộp thoại **Create API key**, lựa chọn **Key owner** (`Me (user key)` hoặc `Service key`) chỉ xuất hiện nếu bạn là manager. Member luôn tạo user key.

User key ngừng hoạt động khi chủ sở hữu của nó bị vô hiệu hóa, bị gỡ khỏi workspace, hoặc bị xóa. Việc thu hồi là vĩnh viễn: kích hoạt lại người đó không khôi phục các key cũ của họ. Service key không gắn với ai. Dùng chúng cho job CI, bot dùng chung và bất cứ thứ gì phải tồn tại lâu hơn một thành viên nhóm.

Key cũng có thể được giới hạn ở một số model hoặc combo nhất định, được đặt thời hạn (7, 30 hoặc 90 ngày, hoặc một ngày tùy chọn), và được đặt giới hạn chi tiêu. Danh sách nhóm các key thành **My keys**, **Workspace service keys** và **Other users' keys**. Manager thấy nhóm cuối.

---

## Grant

Một **grant** cho phép một kết nối được dùng bên ngoài workspace của nó. Dùng nó để chia sẻ một kết nối với một workspace khác, hoặc với một thành viên, mà không cần di chuyển kết nối.

- Tạo grant từ thao tác **Share** trên một kết nối (**Providers**). Chọn **A workspace** hoặc **One member**.
- Tùy chọn giới hạn model, đặt số request mỗi phút và số token mỗi phút, và gắn một ngân sách với một khoảng thời gian (window).
- Các kết nối API key tới provider được đánh dấu có thể chia sẻ, như API key của Anthropic và OpenAI, có thể được chia sẻ bởi workspace manager.
- **Đăng nhập subscription mặc định không thể chia sẻ.** Đăng nhập OAuth luôn được tính là gắn với subscription. Owner hoặc admin phải bật **Allow sharing subscription connections** trong **Settings → Security & access** rồi chấp nhận cảnh báo điều khoản provider cho mỗi lần chia sẻ. Đọc [Điều khoản provider](/vi/users/provider-terms) trước khi làm.
- Người nhận thấy các kết nối được chia sẻ trong **Shared with you** trên trang Providers.
- Di chuyển một kết nối sang workspace khác sẽ thu hồi các grant đang hoạt động của nó. Xem [Nhóm](/vi/users/teams).

---

## Ngân sách

Một **ngân sách** (budget) giới hạn chi phí, token hoặc request trong một khoảng thời gian. Bạn quản lý chúng trong **Usage → Budgets**.

| Cấp           | Áp dụng cho                                          |
| ------------- | ---------------------------------------------------- |
| **API key**   | Một key                                              |
| **User**      | Một người, trên tất cả key của họ (chỉ admin)        |
| **Member**    | Một người trong một workspace                        |
| **Workspace** | Mọi thứ trong workspace                              |
| **Grant**     | Lưu lượng được định tuyến qua một kết nối dùng chung |

- **Khoảng thời gian (window):** hằng ngày, hằng tuần hoặc hằng tháng theo ranh giới lịch UTC, hoặc tổng (không bao giờ đặt lại).
- **Giới hạn:** chi phí bằng USD, token, request. Một ngân sách cần ít nhất một giới hạn. Một phần trăm **giới hạn mềm** (soft limit) tùy chọn chỉ đưa ra cảnh báo.
- **Thông báo:** tokenhop gửi một thông báo cho mỗi ngân sách mỗi khoảng thời gian khi chi tiêu vượt giới hạn mềm, và một thông báo khi ngân sách lần đầu từ chối một request. Việc từ chối có thể xảy ra trước khi giới hạn được dùng hết, vì phép kiểm tra tính cả ước tính của request và các request vẫn đang xử lý, nên các request nhỏ hơn vẫn có thể lọt qua cho đến khi khoảng thời gian đặt lại. Những người xem được ngân sách sẽ nhận một toast khi trang Usage đang mở, và **Usage → Budgets** đánh dấu ngân sách **Soft limit reached** hoặc **Limit hit** cho đến khi khoảng thời gian đặt lại. Mỗi thông báo cũng được ghi vào audit log. Khởi động lại hoặc khôi phục bản sao lưu không lặp lại thông báo trong cùng khoảng thời gian, trừ khi việc khôi phục thay đổi giới hạn của ngân sách: giống như mọi thay đổi giới hạn, điều đó kích hoạt lại các thông báo. Thay đổi giới hạn hoặc phần trăm giới hạn mềm của ngân sách trong một khoảng thời gian sẽ kích hoạt lại các thông báo, để chúng có thể gửi lại cho giới hạn mới.
- **Webhook:** mỗi workspace cũng có thể gửi thông báo tới một URL của riêng bạn. Xem [Webhook ngân sách](#webhook-ngân-sách) bên dưới.
- **Mọi cấp đều được tính.** Một request phải vượt qua ngân sách key, user, member và workspace, cộng thêm ngân sách grant khi nó được định tuyến qua một grant. Nếu bất kỳ cấp nào vượt mức, request bị từ chối.
- **Đặt trước trước khi gọi.** Trước khi gửi bất cứ thứ gì lên upstream, tokenhop ước tính chi phí của request và đặt trước (reserve) nó ở mọi cấp. Nếu phần đặt trước không vừa, client nhận HTTP `429` với lỗi kiểu OpenAI: `code: "budget_exceeded"`, kèm `level` và `window` đã bị vượt. Sau phản hồi, phần đặt trước được thay bằng usage đã ghi nhận; nếu request kết thúc mà không có usage được ghi nhận, phần giữ chỗ được giải phóng. Ước tính dùng input cộng `max_tokens`, hoặc một lượng cố định nhỏ cho các model không có giá và các request không tính theo token, nên chi tiêu thực tế có thể vượt giới hạn. Ngân sách là cơ chế kế toán riêng của tokenhop, một lan can bảo vệ, không phải cam kết về hóa đơn: để có mức trần cứng, hãy đặt thêm giới hạn chi tiêu tại provider.
- **Ai được thay đổi gì:** manager có thể thêm ngân sách và hạ chúng. **Nâng hoặc gỡ** một giới hạn cần instance owner hoặc admin. Ngân sách key không thể vượt ngân sách workspace cho cùng khoảng thời gian.
- **Khi không có Users & teams:** admin dashboard có thể đặt ngân sách **Workspace** và **API key** trên workspace Default. Cơ chế áp dụng và lỗi 429 là như nhau. Ngân sách user, member và grant cần Users & teams. Bật nó sau này vẫn giữ các ngân sách này. Khi đã có tài khoản, owner hoặc admin cần một membership trong Default để quản lý chúng. Điều này bao gồm cả khi đăng nhập bị tắt: bộ chọn API key ở đó cũng liệt kê các key của workspace Default.
- **Di chuyển ngân sách:** bản export cấu hình (**Settings → Data & backup**) mang theo các ngân sách của workspace Default: ngân sách workspace, API key, member và grant, hoặc chỉ ngân sách workspace và API key khi Users & teams đang tắt. Một bản export workspace chỉ mang ngân sách riêng của workspace đó. Cả hai chỉ mang giới hạn, không bao giờ mang chi tiêu hay thông báo. Khi import, ngân sách mà key, member hoặc grant của nó không tồn tại trên instance này sẽ bị bỏ qua và được liệt kê trong bản xem trước import; nó không bao giờ được gắn vào thứ khác. Trong import cấu hình, ngân sách trùng với một ngân sách hiện có (cùng cấp, đối tượng và khoảng thời gian) được cập nhật tại chỗ, và ngân sách API key cao hơn ngân sách workspace cho khoảng thời gian của nó sẽ bị bỏ qua trừ khi nó nâng một ngân sách key hiện có (cùng quy tắc với **Usage → Budgets**). Import workspace không bao giờ gộp: nếu đích đã có ngân sách workspace cho khoảng thời gian đó, toàn bộ import bị từ chối (`TRANSFER_CONFLICT`). Giới hạn không hợp lệ làm hỏng toàn bộ import; các trường không xác định trong một mục ngân sách bị bỏ qua kèm cảnh báo. Các file từ phiên bản cũ hơn, không có ngân sách, được import như trước. Một bản sao lưu toàn bộ instance mang mọi ngân sách khi Users & teams đang bật, và ngân sách workspace cùng API key của workspace Default khi nó đang tắt (chỉ giới hạn, không bao giờ chi tiêu hay thông báo). Khôi phục một bản sao lưu cũ hơn không có ngân sách sẽ giữ các ngân sách hiện tại khi Users & teams đang bật, hoặc khi lưu key dạng thường (legacy); khi Users & teams tắt và key dạng băm, nó sẽ xóa chúng. Webhook ngân sách không bao giờ được đưa vào bản export cấu hình, workspace hay instance.
- **Xóa một key:** xóa một API key khi không có Users & teams (lưu key dạng legacy) cũng xóa các ngân sách của nó, và mỗi lần xóa được ghi vào audit log. Khi key dùng lưu trữ dạng băm (Users & teams), xóa key sẽ thu hồi nó và giữ lại các ngân sách.
- **Xóa một người dùng:** xóa một người dùng cũng xóa ngân sách trên những gì đi kèm họ: ngân sách user của họ, các ngân sách member của họ, ngân sách trên API key của họ (lưu key dạng băm; key legacy không có chủ sở hữu và giữ ngân sách của chúng) và trên các grant được cấp cho họ, và mọi ngân sách trong workspace cá nhân của họ (bao gồm ngân sách trên các grant từ kết nối của workspace đó cho người khác). Mỗi lần xóa được ghi vào audit log.
- **Khôi phục:** khôi phục một bản sao lưu sẽ xóa các ngân sách có đối tượng đã bị việc khôi phục thay thế: ngân sách API key, grant, member và user mà key, grant, membership hoặc người dùng của nó không còn tồn tại. Mỗi lần xóa này được ghi vào audit log. Một bản sao lưu tạo khi Users & teams đang tắt cũng thay thế ngân sách workspace và API key của workspace Default: những ngân sách mà bản sao lưu không có sẽ bị xóa, và mỗi lần xóa được ghi vào audit log. Khôi phục một bản sao lưu cũ hơn không có ngân sách khi Users & teams tắt và key dạng băm sẽ xóa chúng qua việc thay thế workspace, không có mục audit cho từng ngân sách (xem ở trên). Khôi phục một snapshot instance mang dữ liệu users & teams (định dạng v2 hoặc v3) sẽ xóa mọi webhook ngân sách; hãy thêm lại chúng sau đó. Khôi phục snapshot legacy (v1) giữ nguyên chúng.
- Lưu lượng subscription không có hóa đơn theo token. Chi tiêu của nó được hiển thị dưới dạng ước tính ("Notional spend … estimate, not billing").

### Webhook ngân sách

Một workspace có thể có một webhook tùy chọn, đặt trong **Usage → Budgets** bên dưới danh sách ngân sách. tokenhop gửi tới nó một `POST` có chữ ký cho cùng hai sự kiện như các thông báo ở trên: vượt giới hạn mềm và lần từ chối đầu tiên, một lần cho mỗi ngân sách mỗi khoảng thời gian. Khởi động lại không gửi lại chúng. Thay đổi giới hạn hoặc % giới hạn mềm trong khoảng thời gian sẽ kích hoạt lại thông báo, và lần vượt tiếp theo được gửi với một `id` mới.

- **Ai quản lý:** khi Users & teams bật, là các owner và manager của workspace (instance owner hoặc admin cần một membership trong workspace). Khi Users & teams tắt, là admin dashboard, cho workspace Default. Mọi thay đổi được ghi vào audit log.
- **Signing secret:** tokenhop tạo một secret (`whsec_…`) khi bạn thêm webhook và hiển thị nó **một lần**. Hãy sao chép ngay lúc đó. **Rotate secret** thay thế nó ngay lập tức; secret cũ ngừng hoạt động. Khi mã hóa thông tin xác thực đang hoạt động (được bật cùng Users & teams; xem [Bảo mật](/vi/users/security)), secret được mã hóa khi lưu trữ; trước đó nó được lưu như các thông tin xác thực provider khác. Nó không bao giờ xuất hiện trong phản hồi API, log, mục audit hay bản export.
- **Enabled:** tắt webhook để tạm dừng gửi mà không mất URL hay secret.

Phần thân request là JSON:

```json
{
  "type": "budget.soft_limit",
  "id": "<budgetId>:soft:<windowStart>:<12 hex>",
  "budgetId": "…",
  "workspaceId": "…",
  "scope": { "type": "workspace", "id": "…" },
  "window": "day",
  "windowStart": "2026-11-05T00:00:00.000Z",
  "resetAt": "2026-11-06T00:00:00.000Z",
  "limits": { "usd": 10, "tokens": null, "requests": null },
  "spent": { "usd": 8.1, "tokens": 0, "requests": 12 },
  "threshold": { "percent": 80 },
  "timestamp": "2026-11-05T14:02:11.000Z"
}
```

`type` là `budget.soft_limit` hoặc `budget.hard_limit` (lần từ chối đầu tiên). `threshold.percent` là phần trăm giới hạn mềm của ngân sách với thông báo mềm và `100` với thông báo cứng. `resetAt` là `null` với ngân sách tổng.

Header:

- `x-tokenhop-signature: t=<unix seconds>,v1=<hex>`, trong đó `v1` là HMAC-SHA256 của `<t>.<raw body>` với khóa là signing secret.
- `x-tokenhop-webhook-id`: cùng giá trị với `id` trong phần thân. Nó giữ nguyên qua các lần thử lại của một thông báo, nên dùng nó để loại bỏ trùng lặp. Một thông báo được kích hoạt lại do thay đổi giới hạn hoặc % mềm sẽ nhận `id` mới.

Để xác minh một request trong Node, hãy dùng phần thân thô đúng như khi nhận được:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(rawBody, signatureHeader, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(signatureHeader.split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const given = Buffer.from(parts.v1 ?? "", "hex");
  const want = Buffer.from(expected, "hex");
  return given.length === want.length && timingSafeEqual(given, want);
}
```

Gửi đi:

- Việc gửi không bao giờ làm chậm hay chặn các request gateway: nó chạy nền sau khi thông báo được ghi nhận.
- Tối đa 3 lần thử: lần đầu ngay lập tức, lần thứ hai 2 giây sau khi lần đầu thất bại, lần thứ ba 10 giây sau đó. Mỗi lần thử (tra cứu DNS, kết nối và phản hồi) có hạn chót 5 giây. Bất kỳ `2xx` nào là thành công. Lỗi DNS, lỗi mạng, timeout, `5xx`, `408` và `429` được thử lại; `3xx` và các `4xx` khác thì không. Chuyển hướng không bao giờ được theo.
- Một lần gửi vẫn đang chờ khi tokenhop dừng sẽ bị bỏ.
- Lỗi được ghi log chỉ với host đích, không bao giờ với URL đầy đủ hay secret.

Đích được phép:

- Mặc định chỉ các URL `https` trên internet công cộng. URL có username, mật khẩu hoặc `#fragment` bị từ chối. Khi lưu, tokenhop kiểm tra chính URL: scheme, IP dạng literal hoặc tên host bị chặn, và userinfo. Trước mỗi lần thử, tokenhop phân giải tên host và kiểm tra mọi địa chỉ trả về; chỉ một địa chỉ bị chặn là lần thử bị từ chối.
- Instance owner hoặc admin có thể bật **Settings → Security & access → Budget webhooks: allow private networks** để cho phép thêm các địa chỉ riêng (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`), loopback và `localhost`, địa chỉ IPv6 unique local, và `http` thường. Khi cài đặt này bật, tokenhop cũng hỏi resolver của hệ thống (file hosts và các DNS search domain) khi DNS công cộng không biết một tên, ví dụ `host.docker.internal`; mọi địa chỉ nó trả về đều được kiểm tra theo cùng cách. Khi không có cài đặt này, chỉ dùng câu trả lời từ DNS công cộng.
- Địa chỉ link-local (`169.254.0.0/16`, `fe80::/10`) và các endpoint metadata đám mây (`169.254.169.254`, `100.100.100.200`, `168.63.129.16` (Azure WireServer), `fd00:ec2::254`, `fd20:ce::254`, `fd00:c1::a9fe:a9fe`, `metadata.google.internal`, `metadata.goog`, `metadata`, `instance-data`) luôn bị chặn, kể cả khi cài đặt đó bật.

Webhook không nằm trong bất kỳ bản export nào. Khôi phục một snapshot instance mang dữ liệu users & teams (định dạng v2 hoặc v3) sẽ xóa chúng; khôi phục legacy (v1) giữ nguyên chúng.

---

## Đăng nhập và Phiên

- **Sign out** (menu tài khoản) chỉ kết thúc phiên trình duyệt hiện tại. Các thiết bị khác của bạn vẫn đăng nhập.
- **Sign out everywhere** kết thúc mọi phiên trên mọi trình duyệt và thiết bị. Nó cũng có trong **Settings → My account**, nơi liệt kê các thiết bị bạn đang đăng nhập.
- Admin có thể dùng **Sign out everywhere** trên trang của một người dùng trong **Admin → Users**. Việc đó chỉ kết thúc các phiên trình duyệt của họ; API key của họ vẫn hoạt động.
- Vô hiệu hóa người dùng, thay đổi vai trò hoặc thay đổi mật khẩu của họ cũng kết thúc các phiên của họ.

---

## Tiếp theo

- Thiết lập cho gia đình: [Gia đình](/vi/users/households)
- Thiết lập nhóm dùng chung, audit log và offboarding: [Nhóm](/vi/users/teams)
- Mã hóa, sao lưu master key, export và import: [Bảo mật, khóa và sao lưu](/vi/users/security)
- Đăng nhập bằng identity provider: [SSO](/vi/users/sso)
- Những đăng nhập nào bạn được chia sẻ: [Điều khoản provider](/vi/users/provider-terms)
