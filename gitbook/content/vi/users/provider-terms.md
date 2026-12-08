# Điều khoản Provider và Chia sẻ

Tại sao các đăng nhập subscription (Claude Pro/Max, ChatGPT/Codex, GitHub Copilot Individual và tương tự) vẫn là cá nhân trong tokenhop, nên chia sẻ gì thay vào đó, và điều gì xảy ra khi một admin vẫn chia sẻ một đăng nhập như vậy.

> **Đây không phải tư vấn pháp lý.** Các điều khoản dưới đây áp dụng cho **tài khoản của chính bạn** với từng provider. tokenhop không thể cấp cho bạn những quyền mà provider chưa cấp, và nó không quyết định thỏa thuận của bạn cho phép điều gì. Điều khoản của provider thay đổi; các trích dẫn ở đây được kiểm tra vào **2026-10-20**. Hãy đọc điều khoản hiện hành cho gói của bạn trước khi chia sẻ bất cứ thứ gì. Về thuật ngữ dùng ở đây (workspace, kết nối, grant), xem [Khái niệm](/vi/users/concepts).

---

## Tóm tắt

- Một **đăng nhập subscription** (bạn đăng nhập bằng tài khoản cá nhân, tokenhop lưu OAuth token) dành cho người đã mua nó.
- Một **API key** hoặc một **gói business/team** với mỗi người một suất là cách để gia đình hay nhóm chia sẻ quyền truy cập theo cách provider mong đợi.
- Vì vậy tokenhop giữ các kết nối subscription trong workspace cá nhân của chủ sở hữu và **mặc định không cho phép chia sẻ chúng**. Chia sẻ một kết nối như vậy là thao tác admin có chủ ý, có cảnh báo và được ghi audit.

---

## Các Provider Nói gì

Các trích dẫn được sao chép từ các trang được nêu tên, **kiểm tra 2026-10-20**. Mọi nội dung không nằm trong trích dẫn là phần tóm tắt của chúng tôi, không phải lời của provider.

### Anthropic (Claude Pro, Max)

Consumer Terms of Service ([anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms), kiểm tra 2026-10-20), mục 2:

> You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else.

Mục 3 cũng liệt kê, trong số những điều bạn không được làm:

> Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise.

Trang pháp lý và tuân thủ của Claude Code ([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance), kiểm tra 2026-10-20), "Authentication and credential use":

> Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users.

Cùng trang đó nói rằng API key là con đường cho sản phẩm và việc sử dụng chung, và rằng nó không hạn chế khách hàng cấp API key của riêng họ cho người dùng được ủy quyền của chính họ, "provided the resulting usage is billed to the key owner under their agreement with Anthropic (or the applicable provider) and is not resold or intermediated as described above."

### OpenAI (ChatGPT, Codex với gói ChatGPT)

Terms of Use ([openai.com/policies/terms-of-use](https://openai.com/policies/terms-of-use/), có hiệu lực từ ngày 1 tháng 1 năm 2026, kiểm tra 2026-10-20), "Registration and access":

> You may not share your account credentials or make your account available to anyone else and are responsible for all activities that occur under your account.

Cùng trang đó nói "Our Business Terms govern use of ChatGPT Enterprise, our APIs, and our other services for businesses and developers."

Using Codex with your ChatGPT plan ([help.openai.com](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), kiểm tra 2026-10-20), "Terms for using Codex":

> When you sign in to Codex using an existing ChatGPT account, the ChatGPT Terms of Use and Privacy Policy—or the corresponding online services agreement for OpenAI API and ChatGPT Enterprise, Education or Business Users—apply to data shared between Codex and ChatGPT.

### GitHub (Copilot Individual)

GitHub Terms of Service ([docs.github.com](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), có hiệu lực từ ngày 27 tháng 4 năm 2026, kiểm tra 2026-10-20), mục B.3 "Account Requirements":

> Your login may only be used by one person — i.e., a single login may not be shared by multiple people. A paid Organization may only provide access to as many Personal Accounts as your subscription allows.

Plans for GitHub Copilot ([docs.github.com](https://docs.github.com/en/copilot/concepts/billing/individual-plans), kiểm tra 2026-10-20) liệt kê Copilot Free, Student, Pro, Pro+ và Max là các gói cá nhân, và nói về Copilot Business:

> Made for organizations and enterprises, this plan offers centralized management and Copilot policy control for organization members.

### Các provider khác

tokenhop **chưa** xem xét điều khoản của các provider khác (Google, Cursor, Kiro, v.v.). Cảnh báo của nó cho các provider đó nói rõ điều này và yêu cầu bạn đọc điều khoản của provider trước.

---

## Nên Chia sẻ Gì Thay vào đó

| Thay vì chia sẻ...                | Hãy chia sẻ                                                                      | Lý do                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Một đăng nhập Claude Pro/Max      | Một kết nối **API key** Anthropic, hoặc cho mỗi người một gói riêng              | API key là con đường được provider hỗ trợ cho việc người khác sử dụng.                |
| Một đăng nhập ChatGPT/Codex       | Một kết nối **API key** OpenAI, hoặc một gói doanh nghiệp với mỗi người một suất | Việc dùng doanh nghiệp và API chịu các điều khoản khác với tài khoản ChatGPT cá nhân. |
| Một đăng nhập Copilot Individual  | Các suất **Copilot Business**: mỗi người đăng nhập bằng suất của riêng mình      | Một đăng nhập, một người. Các gói tổ chức tính theo suất.                             |
| Bất kỳ đăng nhập cá nhân nào khác | Một kết nối API key, hoặc mỗi người một đăng nhập                                | Cùng logic một người dùng được áp dụng.                                               |

Trong tokenhop, một **kết nối API key** có thể được cấp grant cho một workspace dùng chung hoặc cho một thành viên mà không cần cơ chế ghi đè mô tả bên dưới. tokenhop coi `anthropic`, `openai` và hầu hết các provider API key khác là có thể chia sẻ. Một grant chia sẻ **quyền truy cập thông qua tokenhop**, không phải bản thân key: key của provider vẫn nằm trên server và các thành viên dùng key tokenhop của riêng họ. Đừng bao giờ sao chép hay đưa key provider thô cho người khác, và hãy kiểm tra rằng gói provider của bạn cho phép những người bạn cấp quyền truy cập.

Nếu mỗi người tự mang subscription của mình, không cần chia sẻ gì cả: mỗi người thêm đăng nhập của mình vào **workspace của chính họ** và dùng gateway key của riêng mình. Một gia đình nơi một người có Claude Max và người khác có ChatGPT Plus hoạt động theo cách này. Xem [Khái niệm](/vi/users/concepts) và [Nhóm](/vi/users/teams).

---

## Cách tokenhop Xử lý Kết nối Subscription

### Mặc định không thể cấp grant

- Mọi provider trong tokenhop được đánh dấu **shareable** (có thể chia sẻ) hoặc **personal** (cá nhân). Các provider API key như `anthropic` và `openai` là shareable. Các provider subscription như `claude`, `codex`, `github` (Copilot), `gemini-cli`, `cursor` và các provider "coding plan" giá cố định là personal.
- Một kết nối được thêm bằng **OAuth luôn được coi là personal**, kể cả trên một provider vốn có thể chia sẻ. Một provider mà tokenhop không nhận ra cũng được coi là personal.
- Một kết nối personal **không thể được cấp grant** cho đến khi instance owner hoặc admin thay đổi chính sách instance và chấp nhận cảnh báo cho mỗi lần chia sẻ.
- Provider `github` được phân loại là personal toàn bộ. tokenhop không phân biệt đăng nhập Copilot Business với Individual, nên mọi lần chia sẻ một kết nối `github` đều đi qua cơ chế ghi đè bên dưới.

### Cơ chế ghi đè: rõ ràng, có cảnh báo, được ghi audit

Để chia sẻ một kết nối personal, tất cả các điều kiện sau phải đúng:

1. Users & teams đang bật.
2. Một instance **owner hoặc admin** đã bật **Settings → Security & access → Allow sharing subscription connections** (tắt theo mặc định). Mô tả ở đó ghi: "Lets owners and admins share subscription connections after accepting the provider terms warning. Most provider terms forbid account sharing."
3. Người chia sẻ là instance owner hoặc admin. Workspace manager có thể chia sẻ kết nối API key, nhưng không thể chia sẻ kết nối personal.
4. Trong hộp thoại **Share** của kết nối, admin đọc cảnh báo **Provider terms apply** và đánh dấu **I have read the warning above and accept the provider terms.** Ô đánh dấu vẫn bị vô hiệu khi chính sách đang tắt hoặc người đó không phải admin, và server từ chối grant không có xác nhận (403).

Server đóng dấu thời điểm xác nhận lên grant và ghi một sự kiện audit, `connectionGrant.create`; thu hồi grant sẽ ghi `connectionGrant.revoke`. Các sự kiện chỉ chứa id và metadata, không bao giờ chứa thông tin xác thực. Admin có thể xem lại chúng trong **Watch → Audit log**.

Cảnh báo được viết riêng cho từng họ provider (Anthropic, OpenAI, GitHub, Google), với một phiên bản chung cho tất cả các provider khác. Mỗi cảnh báo kết thúc bằng việc nói rằng ghi đè có thể vi phạm điều khoản của provider đó. Khi chia sẻ, bạn chấp nhận rủi ro đó cho tài khoản của chính mình: tokenhop ghi lại xác nhận nhưng không làm cho việc chia sẻ trở nên tuân thủ.

Một lần chia sẻ có thể được giới hạn ở một số model nhất định, tốc độ request và token, và một ngân sách ngay trong cùng hộp thoại. Xem [Nhóm](/vi/users/teams) về ngân sách và [Bảo mật](/vi/users/security) về cách lưu trữ thông tin xác thực.

---

## Danh sách Kiểm tra Trước khi Chia sẻ Subscription

- [ ] Tôi đã đọc điều khoản hiện hành cho chính xác gói này, không phải một bản tóm tắt.
- [ ] Không có kết nối API key hay gói doanh nghiệp nào làm được việc này.
- [ ] Theo những gì tôi biết, mọi người dùng nó đều nằm trong phạm vi thỏa thuận của chủ tài khoản. Nếu không chắc, tôi sẽ không chia sẻ.
- [ ] Tôi hiểu provider có thể đình chỉ tài khoản, điều này ảnh hưởng đến mọi người đang dựa vào nó.

---

## Bước Tiếp theo

- [Khái niệm](/vi/users/concepts): workspace, cá nhân so với dùng chung, kết nối
- [Nhóm](/vi/users/teams): grant, ngân sách và thành viên
- [Bảo mật](/vi/users/security): mã hóa và sao lưu
