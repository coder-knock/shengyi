# 声译主页 · 部署手册

主页源码在 `site/`，线上地址 **https://shengyi.coderknock.com**。

## 1. 站点结构

| 路径 | 内容 | 是否入库 |
| --- | --- | --- |
| `site/index.html` | 首页（Hero / 能力 / 界面预览 / 三步上手 / 下载 / FAQ） | ✅ |
| `site/assets/site.css` | 深色 + `#00D4FF` 品牌样式 | ✅ |
| `site/assets/knock-voice.svg` | 品牌图标 | ✅ |
| `site/llms.txt`、`site/robots.txt` | 给 AI 爬虫与搜索引擎的说明 | ✅ |
| `site/assets/img/*.png` | 产品截图（来自 `docs/`） | ❌ 生成 |
| `site/download/*.zip` | 可下载的安装包（来自 `dist/`） | ❌ 生成 |

## 2. 构建与部署

```bash
bash scripts/build-site.sh          # 组装 site/（截图 + 下载包）并校验版本一致
cd <仓库根>
esa-cli deploy --name shengyi --assets ./site --environment production --skip-update-check
```

- ⚠️ `esa-cli` 必须**回 git 仓库根**执行：`--assets` 的相对路径按仓库根解析。
- ⚠️ 依赖 `esa.toml`（`name = "shengyi"` + `[assets] directory = "./site"`），否则 `esa-cli domain` 等子命令会报 `Missing ESA project configuration`。
- ⚠️ `esa-cli` 的凭证在 `~/.esa/config/default.toml`（AK/SK），不需要每次 `login`。

## 3. 绑定域名与证书

```bash
esa-cli domain add shengyi.coderknock.com
```

**证书要单独申请**：ESA 站点 `coderknock.com` 的免费证书是**单域名**的（`hot` / `gta6` 各一张），新域名不会自动继承，否则边缘会拿 `hot` 的证书应答新域名 → 浏览器 TLS 校验失败。

```bash
# ESA OpenAPI（2024-09-10）：ApplyCertificate = 申请免费证书
Action=ApplyCertificate  SiteId=<站点 ID>  Domains=shengyi.coderknock.com
# 返回 Status=Applying，约 3~4 分钟后变 OK（Let's Encrypt，90 天）
```

- 站点 ID：`ListSites` → `SiteName=coderknock.com` 的 `SiteId`（当前 184111908014288）。
- 签发前提：域名已经 CNAME 到 `*.a1.initww.com`（否则校验失败）。

### ESA OpenAPI 签名（本机实测）

服务端算出的 StringToSign 用 **`&` 连接**而不是换行：

```
StringToSign = <Method> & %2F & PercentEncode(CanonicalizedQueryString)
Signature    = Base64(HMAC-SHA1(AccessKeySecret + "&", StringToSign))
```

- `PercentEncode`：`~` 不编码，`/` 编码为 `%2F`。
- endpoint 取 `~/.esa/config/default.toml` 的 `endpoint`（`esa.cn-hangzhou.aliyuncs.com`，需补 `https://`）。
- 可用动作：`ListSites` / `ListCertificates` / `ApplyCertificate` / `DeleteCertificate` / `ListRecords` / `ListSiteRoutes`。
- 证书签发状态用 `ListCertificates` 轮询（看 `Result[].SAN` 与 `Status`）。

## 4. DNS（需在 Cloudflare 面板手动加）

| 类型 | 名称 | 值 | 代理状态 |
| --- | --- | --- | --- |
| CNAME | `shengyi` | `shengyi.coderknock.com.a1.initww.com` | 仅 DNS（灰云） |

- 站点 `coderknock.com` 是 **CNAME 接入** ESA（`CnameZone=a1.initww.com`），子域名的 CNAME 目标形如 `<完整域名>.a1.initww.com`。
- Cloudflare 侧可用 wrangler OAuth 查询（`zone:read`），但**没有 `dns_records` 权限** → 建记录必须手动。
  - 刷新 OAuth：`node ~/.workbuddy/skills/cloudflare-wrangler-oauth/scripts/refresh-wrangler-token.mjs`
  - 重新授权：`~/.workbuddy/binaries/node/workspace/node_modules/.bin/wrangler login`（清代理环境变量，浏览器回调 8976）
  - 想让脚本自动建记录，需要另给一个带 `Zone → DNS → Edit` 的 API Token（`CLOUDFLARE_API_TOKEN`）。

## 5. 回验（别只看部署命令没报错）

```bash
# 1) 边缘按 Host 响应（绕过 DNS 与证书，直接打 ESA 节点）
curl -s --noproxy '*' -k -o /dev/null -w "%{http_code}\n" https://<ESA边缘IP>/ -H "Host: shengyi.coderknock.com"

# 2) 域名直连（证书、解析、页面都要对）
curl -s --noproxy '*' -o /dev/null -w "%{http_code} TLS=%{ssl_verify_result}\n" https://shengyi.coderknock.com/

# 3) 证书覆盖范围
echo | openssl s_client -connect shengyi.coderknock.com:443 -servername shengyi.coderknock.com 2>/dev/null \
  | openssl x509 -noout -subject -ext subjectAltName

# 4) 关键资源
for p in / /assets/site.css /llms.txt /download/shengyi-extension-<版本>.zip; do
  curl -s --noproxy '*' -o /dev/null -w "$p → %{http_code} %{size_download}B\n" "https://shengyi.coderknock.com$p"
done
```

## 6. 本地代理的坑（国内开发者必看）

本机系统代理（`127.0.0.1:29290`）由 **Aurora** 提供（`~/Library/Application Support/com.wonderustech.aurora.mac`，配置是加密的，改不了；v2rayN 也在，但当前不是它接管系统代理）。

现象：境外节点解析不了阿里云 CDN 的 `*.a1.initww.com` CNAME 链 → 走代理访问 `shengyi.coderknock.com` 会失败（curl 000 / 浏览器 ERR_CONNECTION_CLOSED 或 502），而 `hot` 因为解析缓存还在所以正常。

两条修法：

1. **系统代理绕过列表**（最快，已应用）：
   ```bash
   networksetup -setproxybypassdomains "Wi-Fi" localhost 127.0.0.0/8 ::1 shengyi.coderknock.com
   ```
   ⚠️ 该命令会**整体替换**列表，务必带上原有条目；Aurora 可能在重启时重写列表。
2. **Aurora 界面加直连规则**（持久）：规则里加 `domain_suffix: coderknock.com → direct`。

> 排查口诀：curl 读环境变量代理，Chromium 读 macOS 系统代理 ——「curl 通 ≠ 浏览器通」，且 `NO_PROXY` 与系统绕过列表是两套东西。
