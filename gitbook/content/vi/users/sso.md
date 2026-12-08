# Đăng nhập Một lần (OIDC và SAML)

Cho phép mọi người đăng nhập vào tokenhop bằng identity provider (IdP) của bạn, và ánh xạ các nhóm IdP tới vai trò instance và workspace. Trang này hướng dẫn một ví dụ cụ thể với authentik, sau đó liệt kê chính xác các cài đặt cho OIDC và SAML tổng quát.

> **Ánh xạ nhóm và workspace cần users & teams đang bật.** Việc ánh xạ được mô tả ở đây (nhóm được phép, nhóm admin, nhóm → workspace, chờ phê duyệt) chỉ chạy khi công tắc users & teams đang bật: Settings → Instance → Users & teams, hoặc `TOKENHOP_MULTI_USER=on` (có từ v1.1.0 và tắt theo mặc định). Khi công tắc tắt, SSO chỉ là cách đăng nhập thông thường cho một admin duy nhất. Xem [Khái niệm](/vi/users/concepts) để biết thuật ngữ (vai trò instance, workspace, membership).

---

## Cách Đăng nhập SSO Hoạt động

1. Một người bấm nút SSO trên trang đăng nhập. tokenhop chuyển họ tới IdP của bạn.
2. IdP trả về một danh tính đã xác minh: issuer cộng subject (OIDC `sub`, hoặc SAML NameID) và, thường là, một email và danh sách nhóm.
3. tokenhop tìm tài khoản được liên kết với cặp `(issuer, subject)` đó. **Nó không bao giờ liên kết tài khoản chỉ dựa vào email.**
4. Một danh tính lần đầu xuất hiện sẽ trở thành tài khoản mới. Nó bắt đầu ở trạng thái **Pending approval** trừ khi vai trò mặc định được đặt là **User**, và một admin sẽ phê duyệt nó (xem [Chờ phê duyệt](#chờ-phê-duyệt)).
5. Ở mỗi lần đăng nhập, các nhóm được đọc lại và vai trò cùng membership workspace được đồng bộ lại.

---

## Ví dụ Cụ thể: authentik (OIDC)

### 1. Tạo provider

Trong authentik, tạo một OAuth2/OpenID provider (và một application dùng nó):

- **Client type:** confidential. Ghi lại **Client ID** và **Client Secret**.
- **Redirect URI:** khớp chính xác (strict) với `https://tokenhop.example.com/api/auth/oidc/callback`. Dùng URL công khai thực của bạn.
- **Signing Key: chọn một chứng chỉ.** Chọn bất kỳ cặp certificate-key nào có sẵn (authentik đi kèm một cặp tự ký). Các bản build trước v0.5.2 không thể đăng nhập nếu thiếu nó, và các bản build hiện tại rất khuyến nghị dùng nó (xem bên dưới).

### Tại sao signing key quan trọng

Khi không chọn signing key, authentik ký id_token bằng `HS256` và client secret của provider. Nó không công bố public key (JWKS) nào cho chúng. Hành vi trong tokenhop phụ thuộc vào bản build:

- **Bản build hiện tại** xác minh id_token `HS256`, `HS384` và `HS512` dựa trên client secret, nhưng chỉ khi tài liệu discovery của IdP liệt kê thuật toán đó trong `id_token_signing_alg_values_supported` (khi discovery không liệt kê gì dùng được, chỉ các thuật toán bất đối xứng được chấp nhận). Token không ký (`alg: none`) luôn bị từ chối, và nonce đăng nhập luôn được kiểm tra. Đăng nhập hoạt động.
- **Bản build cũ hơn** (trước v0.5.2) chỉ chấp nhận chữ ký bất đối xứng và không đăng nhập được với token `HS256` mặc định của authentik.

Ngay cả trên bản build hiện tại, hãy chọn một signing key. Settings → Single sign-on → **Test sign-in** cảnh báo khi provider chỉ cung cấp `HS*` và khuyến nghị một key `RS256`. Key bất đối xứng cũng tiếp tục hoạt động nếu client secret được xoay vòng.

### 2. Thêm scope mapping cho groups

authentik mặc định không gửi claim groups. Tạo một **scope mapping** với tên scope `groups` và biểu thức này:

```python
return {"groups": [group.name for group in request.user.all_groups()]}
```

`all_groups()` bao gồm cả nhóm cha. Dùng `user.groups.all()` thay vào đó để chỉ gửi các membership trực tiếp. Sau đó:

- Thêm mapping vào **Scopes** của provider.
- Thêm `groups` vào trường **Scopes** của tokenhop (bước tiếp theo), vì client phải yêu cầu scope này, nếu không authentik sẽ không trả về claim.

tokenhop đọc claim từ id_token trước. Nếu claim không có, nó gọi endpoint UserInfo bằng access token và đọc claim ở đó. Có hai cách để việc này hoạt động với authentik:

- Bật **Include claims in id_token** trên provider, để các nhóm đến trong id_token. Nếu không, authentik chỉ trả về các claim từ scope mapping qua UserInfo.
- Hoặc để tắt và giữ endpoint UserInfo có thể truy cập được. Phản hồi UserInfo phải mang cùng `sub` (và `iss`, nếu có) như id_token, với timeout 5 giây.

**Luôn gửi claim, kể cả với người dùng không có nhóm nào.** Nếu claim bị thiếu hoặc sai định dạng ở cả hai nơi, lượt đăng nhập bị từ chối với "Your sign-in provider did not send group information", ngay cả khi không cấu hình hạn chế nhóm nào. Một danh sách rỗng là được.

### 3. Cấu hình tokenhop

Mở **Settings → Single sign-on**:

| Trường                    | Giá trị                                                              |
| ------------------------- | -------------------------------------------------------------------- |
| Protocol                  | OIDC                                                                 |
| Issuer URL                | `https://auth.example.com/application/o/<slug>/`                     |
| Client ID / Client secret | Từ provider authentik. Secret chỉ ghi được (write-only) sau khi lưu. |
| Scopes                    | `openid profile email groups`                                        |

Bấm **Save OIDC settings**, rồi **Test sign-in** (nó lưu, tải tài liệu discovery và kiểm tra client secret).

Đặt **Sign-in method** thành **Both** trong khi kiểm thử, để đăng nhập bằng mật khẩu vẫn khả dụng. Chuyển sang **SSO only** khi SSO đã hoạt động. Nếu bạn tự khóa mình ra ngoài, xem [Bảo mật](/vi/users/security) cho `tokenhop auth reset-mode password`.

### 4. Đặt chính sách nhóm

Mở **Admin → SSO provisioning** (cần users & teams đang bật và quyền settings: owner hoặc admin):

- **OIDC groups claim:** đường dẫn claim, mặc định `groups`. Claim lồng nhau dùng dấu chấm, tối đa 5 cấp.
- **Default role:** **Pending approval** (mặc định) hoặc **User**.
- **Allowed groups:** mỗi dòng một tên nhóm. **Để trống nghĩa là mọi danh tính đã xác thực đều có thể đăng nhập.** Nếu được đặt, người dùng phải thuộc ít nhất một trong các nhóm đó.
- **Admin groups:** thành viên trở thành instance admin.
- **Workspace mapping:** nhóm → workspace dùng chung + vai trò (Manager, Member hoặc Viewer).

**Preview draft** kiểm thử bản nháp chưa lưu với danh tính của chính bạn. Nó hiển thị các nhóm IdP đã gửi, quyết định đăng nhập, việc khớp admin, vai trò của tài khoản mới và các membership workspace kết quả. Không có gì được lưu và tài khoản của bạn không bị thay đổi.

Tên nhóm được so khớp chính xác (phân biệt hoa thường). Mỗi lần đăng nhập đọc tối đa 100 nhóm, mỗi nhóm tối đa 256 ký tự. Một chuỗi đơn (scalar) được tính là một nhóm; tokenhop không tách các chuỗi phân cách bằng dấu phẩy.

---

## Cách Nhóm Trở thành Vai trò và Membership

- **Allowed groups** kiểm soát việc đăng nhập. Người dùng không thuộc nhóm được phép nào sẽ thấy "Your account is not in a group that may sign in here."
- **Admin groups:** người dùng thuộc một trong các nhóm này và đang là `user` hoặc `pending` sẽ trở thành `admin`, được đánh dấu là do IdP cấp. Nếu sau đó họ rời nhóm, vai trò admin do IdP cấp đó trở về `user`. Admin được thăng cấp thủ công không bị SSO hạ cấp, và **owner** không bao giờ bị SSO thay đổi.
- **Workspace mapping:** mỗi nhóm khớp sẽ thêm người dùng vào workspace đích. Nếu nhiều nhóm trỏ tới một workspace, vai trò **cao nhất** thắng (Manager > Member > Viewer). Chỉ workspace **dùng chung** mới có thể là đích; một ánh xạ tới workspace đã xóa hoặc workspace cá nhân khiến đăng nhập thất bại với "Could not finish setting up your account" cho đến khi bạn sửa ánh xạ.
- **Chỉ các membership có nguồn từ IdP mới được đồng bộ.** Các membership được thêm thủ công hoặc qua lời mời không bao giờ bị động đến. Gỡ một người dùng khỏi một nhóm chỉ gỡ membership mà IdP đã tạo.
- Thay đổi vai trò hoặc membership sẽ thu hồi các phiên của người dùng (session version được tăng), nên họ đăng nhập lại với quyền truy cập mới.

### Chờ phê duyệt

Với **Default role = Pending approval**, các tài khoản SSO mới rơi vào **Waiting for approval** và không thể đăng nhập hay tham gia bất cứ thứ gì. Một admin mở **Admin → Users → người dùng đó** và bấm **Approve as user**. Người dùng đăng nhập lại sau đó. Một [lời mời](/vi/users/teams) hợp lệ sẽ phê duyệt tài khoản trực tiếp với vai trò `user`.

---

## Liên kết Tài khoản SSO của Owner

Owner tồn tại trước khi SSO được cấu hình (nó đến từ đăng nhập bằng mật khẩu). Danh tính SSO chỉ được liên kết với owner thông qua một trong hai bằng chứng rõ ràng, để người lạ đăng nhập trước không thể chiếm tài khoản owner. Cho đến khi owner liên kết, lượt đăng nhập SSO của họ tạo ra một tài khoản riêng, đang chờ phê duyệt.

### Cách 1: `TOKENHOP_OWNER_EMAIL`

Đặt email của owner trong biến môi trường:

```bash
TOKENHOP_OWNER_EMAIL=owner@example.com
```

Lượt đăng nhập SSO đầu tiên có email **đã xác minh** khớp (không phân biệt hoa thường) sẽ được liên kết với owner. Việc này chỉ hoạt động **một lần**. IdP phải gửi `email` **và** `email_verified: true` trong id_token. Nếu không, lượt đăng nhập được cấp như một người dùng riêng đang chờ phê duyệt. Với SAML, một giá trị có dạng email từ thuộc tính email đã cấu hình (hoặc `email`, `mail`, và tương tự) hoặc một NameID định dạng `emailAddress` được tính là đã xác minh.

### Cách 2: setup token

Khi SSO đã được cấu hình và không có `TOKENHOP_OWNER_EMAIL` lẫn liên kết SSO nào, tokenhop in một owner setup token dùng một lần ra output của server lúc khởi động. Tạo token mới bất cứ lúc nào, từ host:

```bash
tokenhop auth setup-token [--port <port>]
```

Token có hiệu lực trong 60 phút và chỉ dùng được một lần. Mở một trong các URL này trên instance của bạn và đăng nhập bằng tài khoản SSO của owner. Mở liên kết trong cửa sổ riêng tư và đừng chia sẻ nó; token chỉ dùng một lần và hết hạn sau 60 phút.

```text
/api/auth/oidc/start?setupToken=<token>
/api/auth/saml/start?setupToken=<token>
```

Việc liên kết là vĩnh viễn. Lệnh này chỉ chạy cục bộ trên host và cần users & teams đang bật.

---

## Xác thực lại bằng SSO cho Sao lưu

Export và import instance cũng như workspace yêu cầu bạn chứng minh lại danh tính. Ngoài mật khẩu, bạn có thể dùng **Verify with single sign-on** trong các hộp thoại sao lưu (**Settings → Data & backup**). Nút này xuất hiện khi tài khoản của bạn có một danh tính OIDC hoặc SAML được liên kết (nếu liên kết cả hai, hãy chọn provider).

- Nó chuyển bạn tới IdP để đăng nhập **mới**. OIDC được yêu cầu xác thực lại (`prompt=login`, `max_age=0`) và id_token phải mang `auth_time`; SAML yêu cầu `ForceAuthn`. Provider bỏ qua `auth_time` không thể dùng cho việc này.
- Bạn quay lại đúng hộp thoại đó với **Verified with single sign-on**. Bằng chứng chỉ dùng **một lần** và kéo dài **5 phút**: đủ cho một lần import hoặc một lần tải xuống.
- Nó gắn với đúng thao tác đó, người dùng của bạn, và (với thao tác workspace) workspace đó. Một lần thử thất bại hoặc dùng lại sẽ tiêu hao nó, và sau đó chỉ chấp nhận một lần kiểm tra SSO mới, không chấp nhận mật khẩu.
- **Import:** trang tải lại ở IdP, nên hộp thoại yêu cầu bạn **chọn lại file sao lưu** sau khi quay lại.
- **Ai:** sao lưu workspace cần **owner** của workspace. Sao lưu instance cần instance **owner hoặc admin**. Ép khôi phục instance thay thế các người dùng khác biệt chỉ dành cho owner.
- **CLI không thể dùng bằng chứng SSO.** Chúng thuộc về phiên trình duyệt; CLI token và các principal cục bộ bị từ chối. Xem [Bảo mật](/vi/users/security) cho cách dùng mật khẩu.

---

## Tham chiếu OIDC Tổng quát

tokenhop dùng authorization-code flow với PKCE (`S256`) và một nonce, và gửi client secret tới token endpoint.

| Cài đặt (Settings → Single sign-on)              | Key                | Mặc định               |
| ------------------------------------------------ | ------------------ | ---------------------- |
| Sign-in method (Password only / SSO only / Both) | `authMode`         | `password`             |
| Protocol (OIDC / SAML 2.0)                       | `ssoType`          | `oidc`                 |
| Issuer URL                                       | `oidcIssuerUrl`    | trống                  |
| Client ID                                        | `oidcClientId`     | trống                  |
| Client secret (write-only)                       | `oidcClientSecret` | trống                  |
| Scopes                                           | `oidcScopes`       | `openid profile email` |
| Button label                                     | `oidcLoginLabel`   | `Sign in with OIDC`    |
| OIDC groups claim (Admin → SSO provisioning)     | `ssoGroupsClaim`   | `groups`               |

- **Redirect URI cần đăng ký tại IdP:** `<public origin>/api/auth/oidc/callback`. Đăng nhập bắt đầu tại `/api/auth/oidc/start`.
- **Public origin:** đặt `BASE_URL` thành đúng scheme, host và port công khai khi tokenhop đứng sau proxy. Nếu không, tokenhop suy ra nó từ các header của request.
- **Discovery:** `<issuer>/.well-known/openid-configuration` phải tải được. Nó phải bao gồm các endpoint authorization, token và JWKS, cộng UserInfo nếu bạn dựa vào cơ chế dự phòng cho groups.
- **Kiểm tra token:** issuer, audience (client ID) và nonce của id_token phải khớp. `RS*`, `PS*`, `ES*` và `EdDSA` được xác minh với JWKS; `HS*` với client secret (xem ở trên).
- **Claim được dùng:** `sub` (bắt buộc, cùng `iss`), `email` và `email_verified` (liên kết owner và lời mời), và `preferred_username`, `email` hoặc `name` cho tên hiển thị.
- **Lỗi callback** xuất hiện trên trang đăng nhập dưới dạng thông báo ngắn, ví dụ `oidc_invalid_state` (lượt đăng nhập đã hết hạn hoặc bắt đầu ở tab khác) và `sso_groups_unavailable`.

---

## Tham chiếu SAML

| Cài đặt                                          | Key                   | Mặc định                |
| ------------------------------------------------ | --------------------- | ----------------------- |
| Single sign-on service URL                       | `samlEntryPoint`      | trống                   |
| SP entity ID / audience                          | `samlIssuer`          | `urn:tokenhop:sp`       |
| IdP X.509 certificate                            | `samlCert`            | trống                   |
| Login button label                               | `samlLoginLabel`      | `Sign in with SAML SSO` |
| Email claim attribute                            | `samlAttributeEmail`  | `email`                 |
| Display name claim                               | `samlAttributeName`   | `name`                  |
| SAML groups attribute (Admin → SSO provisioning) | `samlAttributeGroups` | `groups`                |

- **ACS (callback) URL:** `<public origin>/api/auth/saml/acs`. Đăng nhập bắt đầu tại `/api/auth/saml/start`.
- **SP metadata XML:** `<public origin>/api/auth/saml/metadata` (sao chép hoặc **Download XML** trên trang cài đặt). Metadata được tạo từ origin mà bạn yêu cầu nó, nên hãy mở nó qua URL công khai khi tokenhop đứng sau proxy.
- **Import:** **Upload metadata XML** điền URL SSO và chứng chỉ từ metadata của IdP. **Test sign-in** kiểm tra cấu hình.
- **Chữ ký:** cả response **và** assertion đều phải được ký bằng chứng chỉ bạn đã dán. Response không ký hoặc ký một phần bị từ chối. Độ lệch đồng hồ cho phép: 60 giây.
- **NameID:** NameID là subject ổn định của tài khoản. Dùng `EmailAddress` hoặc `Unspecified`, và một giá trị không thay đổi.
- **Groups:** gửi một thuộc tính đa giá trị có tên như trong **SAML groups attribute** (key chính xác, tên kiểu URI được giữ nguyên văn). Giống như với OIDC, thuộc tính phải có mặt, danh sách rỗng là được.
- **Thay đổi entity ID** trên bản cài đặt hiện có cần thay đổi tương tự ở IdP trong cùng một bước (xem [Nâng cấp](/vi/upgrading)).

---

## Khắc phục Sự cố Đăng nhập

| Thông báo trên trang đăng nhập                           | Ý nghĩa                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Your account is not in a group that may sign in here.    | **Allowed groups** đã được đặt và người dùng không khớp nhóm nào.                                       |
| Your sign-in provider did not send group information.    | Claim hoặc thuộc tính groups bị thiếu. Kiểm tra scope mapping, trường **Scopes** và tên claim.          |
| This single sign-on account isn't linked to a user here. | Một danh tính chưa liên kết không thể được cấp tài khoản. Hãy liên kết owner trước, hoặc hỏi một admin. |
| This account is waiting for an admin to approve it.      | Đang chờ phê duyệt.                                                                                     |
| Could not finish setting up your account.                | Một workspace mapping trỏ tới workspace không tồn tại hoặc workspace cá nhân.                           |

---

## Bước Tiếp theo

- [Khái niệm](/vi/users/concepts): vai trò instance, workspace và membership
- [Nhóm](/vi/users/teams): lời mời, thành viên và quản trị workspace
- [Bảo mật](/vi/users/security): mã hóa, sao lưu và khôi phục khi bị khóa ngoài
