# Bảo mật, Khóa và Sao lưu

Cách tokenhop bảo vệ thông tin xác thực được lưu trữ khi users & teams đang bật, những gì nó không bảo vệ được, và cách sao lưu, xoay vòng và khôi phục an toàn.

> Trang này áp dụng khi users & teams đã bật (Settings → Instance, hoặc `TOKENHOP_MULTI_USER=on`). Tính năng này có từ v1.1.0 và tắt theo mặc định.

Hãy đọc [Khái niệm](/vi/users/concepts) trước để biết thuật ngữ (workspace, vai trò, key). Thiết lập đăng nhập có trong [SSO](/vi/users/sso); quản trị workspace có trong [Nhóm](/vi/users/teams).

---

## Mã hóa Khi Lưu trữ

Khi users & teams đã bật (`TOKENHOP_MULTI_USER=on`) và instance đã khởi động, tokenhop mã hóa thông tin xác thực được lưu trữ bằng envelope encryption AES-256-GCM:

```
master key (KEK)
  └─ wraps one data key (DEK) per workspace
        └─ encrypts that workspace's credential fields
```

- **Master key** không bao giờ được lưu trong cơ sở dữ liệu. Nó là biến môi trường `TOKENHOP_MASTER_KEY` hoặc file `DATA_DIR/keys/master`.
- Mỗi workspace có **data key riêng**. Một ciphertext được sao chép từ kết nối hoặc workspace này sang kết nối hoặc workspace khác sẽ thất bại ở bước xác thực thay vì được giải mã.
- Master key cũng bảo vệ khóa dùng để băm gateway API key.

### Những gì được mã hóa

- Token và API key của kết nối provider: `accessToken`, `refreshToken`, `idToken`, `apiKey`.
- Secret bên trong dữ liệu riêng của provider, như `clientSecret`, `copilotToken`, `cookie` và `secretAccessKey`.
- Secret của custom provider node, như `apiKey` và `authHeader`.
- Secret SSO và MITM của instance: `oidcClientSecret`, `samlPrivateKey`, `samlDecryptionKey`, `samlSigningKey`, `mitmSudoEncrypted`.
- Signing secret của webhook ngân sách.

### Những gì không được mã hóa

- Dữ liệu proxy pool, bao gồm các URL proxy chứa thông tin xác thực.
- Giá trị băm mật khẩu và giá trị băm API key (đây vốn đã là băm một chiều).
- File JWT secret của dashboard, secret trong biến môi trường, và các bảng usage và request.
- Metadata không bí mật như tên kết nối và hạng gói.

### Khi nào nó bật

- Mã hóa kích hoạt lúc khởi động, chỉ khi công tắc đang bật. Lần kích hoạt đầu tiên chỉ có hiệu lực sau khi khởi động lại: bật **Users & teams** trong **Settings → Instance**, hoặc đặt `TOKENHOP_MULTI_USER=on`, rồi khởi động lại. Sau đó, nút bật/tắt trên dashboard bật và tắt users & teams mà không cần khởi động lại, và thông tin xác thực vẫn được mã hóa trong cả hai trường hợp.
- Trước lần kích hoạt đầu tiên, tokenhop ghi một bản sao lưu riêng tư, đã xác minh của cơ sở dữ liệu (xem [Bản sao lưu Tạo khi Kích hoạt](#bản-sao-lưu-tạo-khi-kích-hoạt)).
- Sau khi kích hoạt, dữ liệu lưu trữ vẫn được mã hóa, kể cả khi công tắc bị tắt sau đó.
- Một bản cài đặt chưa từng kích hoạt và giữ công tắc tắt thì không thay đổi gì: không có master key, không có data key, không có gì được mã hóa.

### Những gì nó không bảo vệ được

Mã hóa bảo vệ khỏi việc một file cơ sở dữ liệu, bản sao lưu hoặc bản export bị đánh cắp và đọc **mà không có master key**. Nó **không** bảo vệ khỏi:

- Quản trị viên instance hoặc bất kỳ ai có quyền truy cập shell vào host đang chạy.
- Một tiến trình tokenhop đang chạy bị xâm nhập, một bản dump bộ nhớ, hoặc quyền root trên host.

tokenhop cần master key trong bộ nhớ để tự động làm mới OAuth token, nên instance đang chạy luôn có thể giải mã. Hãy coi host là ranh giới tin cậy.

---

## Sao lưu Master Key

> **Mất master key nghĩa là mất mọi thông tin xác thực đã mã hóa.** Không có cách khôi phục và tokenhop không bao giờ tạo lại hay thay thế một key bị mất.

Sao lưu key cẩn thận như sao lưu cơ sở dữ liệu, **nhưng giữ nó tách biệt khỏi các bản sao lưu cơ sở dữ liệu**. Một bản sao lưu cơ sở dữ liệu không có key của nó thì không phải là con đường khôi phục.

### Key nằm ở đâu

| Nguồn                                         | Định dạng                                                                          |
| --------------------------------------------- | ---------------------------------------------------------------------------------- |
| Giá trị biến môi trường `TOKENHOP_MASTER_KEY` | Mã hóa base64 chuẩn của đúng 32 byte                                               |
| File `DATA_DIR/keys/master`                   | 32 byte thô, mode `0600` bên trong thư mục `keys/` có mode `0700` (bit quyền Unix) |

Chỉ đặt tối đa một nguồn. Nếu có cả hai, biến môi trường sẽ thắng mà không báo gì, nên hãy gỡ một nguồn để key đang hoạt động luôn rõ ràng. Nếu không đặt nguồn nào, lần kích hoạt đầu tiên sẽ tạo file `keys/master` cho bạn.

Để xem instance của bạn dùng nguồn nào (không cần mạng, giá trị không bao giờ được in ra):

```bash
tokenhop keys backup-hint
```

### Điều gì xảy ra nếu key bị mất hoặc sai

- Key bị thiếu hoặc hỏng sẽ chặn việc khởi động cho đến khi bạn khôi phục đúng key. Server không quay về plaintext và không tạo key mới.
- Key sai bị từ chối lúc khởi động trước khi bất cứ thứ gì bị thay đổi.
- Thông tin xác thực được mã hóa bằng key đã mất không thể khôi phục. Bạn sẽ cần liên kết lại các provider.

### Docker và container

Lưu bền `DATA_DIR/keys/master` (nó nằm trong data volume) hoặc cung cấp `TOKENHOP_MASTER_KEY`. Tạo lại container mà không có cái nào trong hai sẽ mất quyền truy cập vào thông tin xác thực đã mã hóa.

### Không nên

- Commit key hoặc đặt nó trong một file `.env` dùng chung.
- Lưu nó cùng chỗ với các bản sao lưu cơ sở dữ liệu.
- Tải nó lên bất cứ đâu qua dashboard. Không có tính năng tải lên qua web; hãy tự cung cấp giá trị biến môi trường hoặc file riêng tư trên host.

---

## Xoay vòng Master Key

Việc xoay vòng chạy với server **đang chạy** trên cùng máy, với vai trò instance owner. Nó cần users & teams đang bật (nếu không, nó trả lời "not available").

```bash
tokenhop keys rotate [--workspace <id>] [--port <port>] [--yes]
```

| Lệnh                                    | Chức năng                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `tokenhop keys rotate`                  | Xoay vòng master key (KEK) và bọc lại (re-wrap) mọi data key của workspace và khóa băm API key |
| `tokenhop keys rotate --workspace <id>` | Chỉ xoay vòng data key của workspace đó và mã hóa lại các dòng thông tin xác thực của nó       |
| `--port <port>` / `-p`                  | Port của server (mặc định `20128`); truyền vào để khớp với port tokenhop đang lắng nghe        |
| `--yes` / `-y`                          | Bỏ qua lời nhắc xác nhận                                                                       |

Không có `--yes`, lệnh sẽ hỏi xác nhận (mặc định là No) và không gửi gì cho đến khi bạn xác nhận. Nó chỉ in id và số lượng key, không bao giờ in vật liệu khóa.

### Ghi chú về xoay vòng master key

- Xoay vòng master key chỉ bọc lại các data key, nên nó nhanh bất kể bạn có bao nhiêu thông tin xác thực.
- Nó **thay thế** key đang dùng và **không** giữ key cũ. **Hãy sao lưu key mới ngay lập tức.**
- Các bản sao lưu tạo trước khi xoay vòng chỉ có thể khôi phục bằng key trước đó. Giữ key đó offline nếu các bản sao lưu đó cần khôi phục được.
- Có các tương đương HTTP chỉ dành cho owner: `POST /api/settings/keys/rotate` (master key) và `POST /api/workspaces/{id}/keys/rotate` (một workspace). Cả hai trả về 404 khi users & teams đang tắt.

### Nếu `TOKENHOP_MASTER_KEY` được đặt

Xoay vòng master key bị từ chối với HTTP 409 và mã `KEK_ENV_MANAGED`, vì tokenhop không thể ghi lại một biến môi trường. Xoay vòng data key của workspace vẫn hoạt động. Để chuyển sang key do file quản lý để có thể xoay vòng:

1. Dừng server.
2. Đặt **chính 32 byte thô của key hiện tại** vào `DATA_DIR/keys/master`, mode `0600`, bên trong thư mục `keys/` có mode `0700`.
3. Gỡ `TOKENHOP_MASTER_KEY` và khởi động server.
4. Kiểm tra rằng việc khởi động và xác thực gateway vẫn hoạt động, rồi xoay vòng.

Đừng tạo một key khác cho việc chuyển đổi này.

---

## Bản sao lưu Tạo khi Kích hoạt

Bật users & teams, và xoay vòng master key, sẽ ghi các bản sao lưu vào `DATA_DIR/db/backups/` trước khi thay đổi dữ liệu của bạn:

| Tiền tố                             | Được ghi trước khi                     |
| ----------------------------------- | -------------------------------------- |
| `gateway-key-activation-`           | Gateway API key được băm               |
| `credential-encryption-activation-` | Thông tin xác thực được mã hóa lần đầu |
| `pre-import-`                       | Mỗi lần khôi phục instance             |
| `users-bootstrap-`                  | Owner được tạo lúc bootstrap           |

Ba loại đầu được bảo vệ và được miễn khỏi việc dọn dẹp tự động. `users-bootstrap-` là bản sao lưu thường và **có thể bị dọn** tự động. Các bản sao lưu `credential-encryption-activation-` cũng được ghi ở mỗi lần xoay vòng master key; những bản này chứa dữ liệu đã mã hóa, không phải plaintext.

Vì các bản sao lưu kích hoạt được tạo **trước** khi thay đổi, chúng có thể chứa thông tin xác thực dạng plaintext và gateway key thô. Các bản sao lưu cuộn cũ hơn và các bản export trước đó cũng vậy.

- Bảo vệ chúng như master key, hoặc xóa chúng khi bạn đã tin chắc vào việc nâng cấp.
- Kích hoạt dọn plaintext khỏi cơ sở dữ liệu đang chạy, không phải khỏi các bản sao lịch sử.
- Khôi phục một bản sao lưu kích hoạt là bước khôi phục thủ công. Giá trị băm không thể đảo ngược, nên tắt users & teams không mang lại việc hiển thị key thô.

Nâng cấp từ tokenhop v1.0.x? Quy trình kích hoạt chỉ có hiệu lực sau khởi động lại, khóa thư mục dữ liệu và ghi chú rollback có trong [UPGRADING.md §6](https://github.com/tokenhop/tokenhop/blob/master/UPGRADING.md).

---

## Export và Import

tokenhop có hai loại file sao lưu. Chúng là các tính năng riêng biệt với phạm vi và quyền khác nhau.

|               | Export workspace             | Export instance                       |
| ------------- | ---------------------------- | ------------------------------------- |
| Ai            | Workspace owner              | Instance owner hoặc admin             |
| Phạm vi       | Tài nguyên của một workspace | Toàn bộ instance                      |
| Passphrase    | Bắt buộc                     | Tùy chọn                              |
| Khôi phục vào | Một workspace bạn sở hữu     | Instance này, thay thế dữ liệu của nó |

Cả hai đều cần **xác thực lại** mỗi lần. Xem [Xác thực lại](#xác-thực-lại).

### Export và import workspace

Di chuyển cấu hình của một workspace sang workspace khác, có thể trên instance khác.

**Bao gồm:** kết nối provider, custom provider node, combo, model alias, custom model, disabled model, các ghi đè cài đặt của workspace, và ngân sách riêng của workspace (chỉ giới hạn).

**Không bao giờ bao gồm:** người dùng, membership, grant, ngân sách key, member, grant và user, chi tiêu và thông báo ngân sách, webhook ngân sách, usage, bản ghi audit hoặc các workspace khác.

Cách hoạt động:

- Thông tin xác thực được **giải mã bằng data key của workspace nguồn và niêm phong lại** dưới một khóa ngẫu nhiên mới chỉ được bảo vệ bằng passphrase của bạn. File không bao giờ chứa master key hay bất kỳ vật liệu khóa thô nào.
- Passphrase là bắt buộc để export và import. Hãy chọn passphrase mạnh và lưu nó tách biệt khỏi file. tokenhop không thể khôi phục passphrase bị mất.
- Import kiểm tra mọi thông tin xác thực trong file **trước khi thay đổi bất cứ thứ gì**, sau đó tạo id mới và mã hóa lại dưới data key của workspace đích.
- Import là tất cả hoặc không gì cả. Nếu một tên hoặc key trùng với thứ đã có ở đích, toàn bộ import bị từ chối (HTTP 409 `TRANSFER_CONFLICT`) kèm danh sách ngắn các xung đột. Một ngân sách workspace bị xung đột khi đích đã có ngân sách workspace cho cùng khoảng thời gian (ví dụ `budget:workspace/day`).
- Bạn phải là **owner** của workspace bạn export từ đó hoặc import vào đó. Các thành viên khác nhận 403; người không phải thành viên nhận 404.
- Có trong dashboard tại **Settings → Data & backup → Workspace backup** (cho các workspace bạn sở hữu; cần vai trò workspace owner) và qua API tại `POST /api/workspaces/{id}/export` và `/import`.

### Export và import instance

Một bản sao lưu đầy đủ của instance, từ **Dashboard → Settings → Data & backup** (hoặc `GET` / `POST /api/settings/database`).

**Bao gồm:** cài đặt, người dùng và danh tính, workspace và membership, kết nối, combo, grant, ngân sách, API key dạng băm, lời mời, sự kiện audit và lịch sử usage. Nó mang **ciphertext và các khóa đã bọc, không bao giờ mang master key.** Webhook ngân sách không được bao gồm. Khôi phục một snapshot mang dữ liệu users & teams (định dạng v2/v3) sẽ xóa các webhook hiện có; khôi phục legacy (v1) giữ nguyên chúng.

> Hãy coi file này là nhạy cảm: nó chứa giá trị băm mật khẩu và thông tin xác thực provider.

Hai dạng, tùy theo passphrase:

- **Không có passphrase.** File giữ thông tin xác thực được mã hóa dưới master key của instance này. Để khôi phục, đích phải được khởi động với **cùng master key**. Khôi phục với key khác bị từ chối (`TRANSFER_ROOT_MISMATCH`) trước khi bất cứ thứ gì bị thay đổi.
- **Có passphrase** (users & teams đang bật, thông tin xác thực đã mã hóa). File còn chứa đồ thị khóa được niêm phong bằng passphrase của bạn, nên bạn có thể khôi phục lên một instance có **master key khác** bằng cách cung cấp passphrase và key riêng của đích. Import một file có passphrase mà không có passphrase sẽ bị từ chối (`TRANSFER_PASSPHRASE_REQUIRED`). Nhập sai passphrase nhiều lần bị giới hạn tốc độ theo IP.

Hành vi khôi phục:

- Nó **thay thế** dữ liệu của instance. tokenhop trước hết chứng minh master key và kiểm tra file, sau đó tạo một bản sao lưu `pre-import-` được bảo vệ, rồi thay thế các bảng. Lỗi xảy ra trước thời điểm đó không thay đổi gì.
- Nếu người dùng trong bản sao lưu khác với instance hiện tại, việc khôi phục bị từ chối với 409 `IMPORT_USER_MISMATCH` và một bản so sánh chỉ gồm metadata. Chỉ **instance owner** mới có thể ghi đè điều này bằng cách ép khôi phục, việc này thay thế các người dùng khác biệt.
- Cài đặt `multiUserEnabled` bên trong bản sao lưu bị bỏ qua, nên việc khôi phục không bao giờ đảo công tắc users & teams.
- Ngân sách đi kèm bản sao lưu: mọi ngân sách khi users & teams đang bật, hoặc ngân sách workspace và API key của workspace Default khi nó đang tắt. Định nghĩa ngân sách chỉ mang giới hạn, không bao giờ mang chi tiêu. Chi tiêu được tính từ usage, nên nó theo usage mà việc khôi phục để lại: một bản sao lưu tạo khi users & teams đang bật cũng mang lịch sử usage, và khôi phục nó sẽ đặt chi tiêu của khoảng thời gian hiện tại bằng những gì lịch sử đó ghi nhận. Bản ghi các thông báo đã gửi không bao giờ được export; việc khôi phục giữ nó cho các ngân sách được giữ nguyên, nên không thông báo nào lặp lại trong cùng khoảng thời gian. Một lần khôi phục thay đổi giới hạn của ngân sách sẽ kích hoạt lại các thông báo của nó, giống như mọi thay đổi giới hạn.
- Instance đã mã hóa chỉ chấp nhận bản export định dạng v3. Ngoại lệ duy nhất là một bản sao lưu cũ hơn, có từ trước khi mã hóa, được khôi phục khi users & teams đang bật, nó sẽ được import vào workspace Default. Các định dạng plaintext khác và định dạng cũ hơn bị từ chối. Export cấu hình di động (cài đặt, combo, ghi đè giá và ngân sách của workspace Default) không bao giờ bao gồm secret.
- Các lần khôi phục lớn được stream thẳng xuống đĩa; route khôi phục bỏ qua proxy của Next nên body không bao giờ bị đệm trong bộ nhớ. Kích thước body được chấp nhận là `TOKENHOP_INSTANCE_IMPORT_MAX_BODY_SIZE`, nếu không có thì `TOKENHOP_PROXY_CLIENT_MAX_BODY_SIZE` (mặc định `128mb`). Giá trị này có thể lớn hơn giới hạn của proxy và được đọc khi chạy.
- Export và import kiểm tra dung lượng đĩa trống trước khi ghi. Không đủ dung lượng sẽ trả về HTTP 507 (`EXPORT_DISK_INSUFFICIENT` hoặc `IMPORT_DISK_INSUFFICIENT`) và không thay đổi gì. Thông báo cho biết cần bao nhiêu dung lượng.
- Một dòng snapshot đơn lớn hơn 64 MiB bị từ chối khi export với HTTP 422 (`EXPORT_ROW_TOO_LARGE`). Hãy xóa hoặc cắt bớt dòng đó rồi export lại.

Xóa một workspace sẽ gỡ data key của nó khỏi cơ sở dữ liệu đang chạy. Việc đó không gỡ các bản sao của khóa đã bọc bên trong các bản sao lưu cũ hơn. Workspace Default không thể bị xóa.

Lịch sử usage của một workspace đã xóa (request, chi tiết request, tổng hằng ngày và chi tiêu ngân sách) vẫn ở trên instance nhưng không thuộc workspace nào. Nó không bao giờ chuyển vào Default, dù bạn khởi động lại tokenhop hay tắt rồi bật lại users & teams, nên không thành viên workspace nào đọc được nó. Chỉ các chế độ xem toàn instance mới hiển thị nó: các trang usage khi users & teams đang tắt hoặc khi có tối đa một người dùng đang hoạt động, và các bản export instance đầy đủ, mà owner và admin có thể tạo và có bao gồm chi tiết request. Không có cách nào để xóa riêng nó. Cài đặt lưu giữ lịch sử usage tùy chọn chỉ xóa các dòng request log cũ; chi tiết request đã tách rời được giữ đến giới hạn bản ghi chi tiết request, còn tổng hằng ngày và chi tiêu ngân sách được giữ lại. Usage ghi nhận khi users & teams đang tắt được gán cho gateway key, hoặc owner cục bộ, đã tạo request. Ngoài ra, usage không được gán là hiếm, ví dụ một request vẫn đang xử lý khi workspace của nó bị xóa. Chỉ usage có từ trước khi users & teams được bật lần đầu mới được chuyển vào Default, một lần, khi owner được tạo.

Usage legacy chỉ được nhận vào Default một lần cho mỗi bản cài đặt; một dấu đánh dấu cục bộ bền vững tồn tại qua các lần import cấu hình và khôi phục instance, kể cả một lần ép khôi phục không có người dùng, nên việc bootstrap owner sau này vẫn để usage đã tách rời ở trạng thái tách rời.

### Xác thực lại

Mọi lần export và import đều chứng minh **ai đang thực hiện**, bằng đúng một trong các cách sau:

- **Mật khẩu.** Mật khẩu hiện tại của chính họ, được kiểm tra trong cùng request. Các lần thất bại được tính vào giới hạn tốc độ đăng nhập. Đã đăng nhập hoặc nắm giữ CLI token là không đủ khi users & teams đang bật.
- **Bằng chứng SSO dùng một lần**, cho các tài khoản chỉ đăng nhập bằng SSO và không có mật khẩu. Trong dashboard, bắt đầu một lượt đăng nhập mới tại identity provider cho đúng thao tác đó. Khi hoàn tất, bạn nhận được một bằng chứng dùng một lần, có hiệu lực khoảng **5 phút**, gắn với thao tác đó, người dùng đó và (với thao tác workspace) workspace đó. Nó chỉ hoạt động cho phiên trình duyệt, không cho CLI token, và không tạo phiên đăng nhập.

Không có bằng chứng dùng được, request bị từ chối (`reauth_required`, hoặc `reauth_unsupported` với tài khoản chỉ dùng SSO mà thử dùng mật khẩu).

---

## Bị Khóa Ngoài

Hai lệnh chạy cục bộ trên host giúp khôi phục quyền truy cập. Cả hai đều giao tiếp với server đang chạy trên cùng máy và cần users & teams đang bật.

### Setup token: liên kết tài khoản SSO của owner

Tạo một owner setup token dùng một lần, có hiệu lực trong 60 phút:

```bash
tokenhop auth setup-token [--port <port>]
```

Mở `/api/auth/oidc/start?setupToken=<token>` (hoặc `/api/auth/saml/start?setupToken=<token>`) trên instance của bạn và đăng nhập bằng tài khoản SSO của owner. Đây là cùng con đường được dùng trên một bản cài đặt SSO mới, và việc liên kết là vĩnh viễn. Mở liên kết trong cửa sổ riêng tư và đừng chia sẻ nó; token chỉ dùng một lần và hết hạn sau 60 phút. Đặt `TOKENHOP_OWNER_EMAIL` là cách thay thế: lượt đăng nhập SSO đầu tiên có email đã xác minh khớp sẽ được liên kết với owner, một lần. Xem [SSO](/vi/users/sso).

### Reset mode: quay lại đăng nhập bằng mật khẩu

Nếu chế độ chỉ đăng nhập SSO khóa bạn ra ngoài (ví dụ identity provider bị sập):

```bash
tokenhop auth reset-mode password [--port <port>]
```

Lệnh này khôi phục đăng nhập bằng mật khẩu cho owner. Nếu owner không có mật khẩu cục bộ, lệnh sẽ hỏi hai lần (ẩn) để nhập mật khẩu mới. Nó chỉ hoạt động từ cùng máy, với vai trò owner, và CLI token không bao giờ được in ra.

---

## Danh sách Kiểm tra Nhanh

- [ ] Master key đã được sao lưu, tách biệt khỏi các bản sao lưu cơ sở dữ liệu
- [ ] Các triển khai Docker hoặc container lưu bền `DATA_DIR/keys/master` hoặc đặt `TOKENHOP_MASTER_KEY`
- [ ] Bạn biết các bản sao lưu kích hoạt nằm ở đâu và đã bảo vệ hoặc xóa chúng
- [ ] Các bản export instance dùng passphrase nếu bạn có thể khôi phục với master key khác
- [ ] Sau khi xoay vòng master key, key mới đã được sao lưu và key cũ được giữ offline nếu các bản sao lưu cũ quan trọng
- [ ] Không ai kỳ vọng mã hóa bảo vệ khỏi quản trị viên host

---

## Bước Tiếp theo

- [Khái niệm](/vi/users/concepts): người dùng, workspace, vai trò và key
- [SSO](/vi/users/sso): đăng nhập OIDC và SAML và liên kết owner
- [Nhóm](/vi/users/teams): lời mời, thành viên và quản trị workspace
