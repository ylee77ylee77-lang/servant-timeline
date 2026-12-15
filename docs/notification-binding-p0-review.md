# 招待服事通知 P0：完整候選變更審查

審查日期：2026-12-15（Asia/Taipei）

基準：`ylee77ylee77-lang/servant-timeline` 的 `main`，`a498813bd768540e5424bb1f52ff39d438f0bd6f`。

本機候選分支：`fix/notification-binding-p0-candidate`。

> 部署版本註記（2026-12-15）：正式 Supabase 已套用 P0，實際版本為 `20261215013421`。原候選檔名為 `20261214181832_notification_binding_p0.sql`；此處只對齊平台產生的版本，SQL 仍為 37,605 bytes，SHA-256 為 `730f9771ddff1245a28dc3593f3a6aa4c86b2a1482cd9c17e733d2522ea1e7e0`。既有 26 筆 migration 歷史未改。本文件保留候選審查當時的狀態，最新 CI 與 App 上線結果請看 [PR #78](https://github.com/ylee77ylee77-lang/servant-timeline/pull/78)。

**本文件及隨附差異是待審查候選版。程式只在隔離的本機工作副本修改；資料庫變更只在可拋棄的本機 PostgreSQL 驗證。未建立遠端分支、commit 或 PR，未修改正式資料庫，未部署。** 本次核准範圍是準備候選程式與資料庫差異；GitHub、預覽部署、正式 migration／部署仍須另行核准。P1 不在此次範圍。

## 1. 本次要解決的問題

目前程式將「已報到的堂次」、「正在瀏覽的堂次」與「管理員測試堂次」混在註冊判斷中。舊版也允許正式註冊回應 409 後再嘗試管理員測試；即使介面顯示主二堂，也不足以證明資料庫正在派送主二堂。另一個獨立缺口是正式與管理員測試規劃器刻意略過第一個時間區塊，因此只有一個節點的流程也可能完全沒有背景通知。

P0 同時處理堂次來源、伺服器確認、第一個時間區塊及非同步競態。只調整前端變數不足以阻止已送出、稍後才抵達資料庫的舊請求；因此候選版增加持久的綁定版本與原子切換。這也是本次需要資料庫 migration 的原因。

必須保留兩個證據界線：程式存在 409 回退路徑，不等於已證明事故當時確實走過此路徑；推播服務回覆接受，也不等於 iPhone 已收到、顯示或震動。本候選版修正已確認的程式缺口，仍須在核准的環境完成實機驗收。

### 修改前後

| 情境 | 舊版缺口 | P0 候選行為 |
|---|---|---|
| 正式報到主二堂，瀏覽另一堂 | 不同狀態來源容易混淆，顯示不足以證明綁定 | 以正式報到 ID 與堂次為唯一正式目標，瀏覽不改正式通知 |
| 管理員未正式報到，選擇主二堂 | 測試目標依賴畫面分頁及目前堂次狀態 | 記錄本帳號明確選擇的測試堂次，保留跨 App 內分頁的選擇 |
| 正式註冊得到 409 | 可能嘗試管理員測試 | 區分版本衝突與資格阻擋；不改成其他模式 |
| 切堂後舊請求才完成 | 單靠前端忽略回應，不能阻止舊請求寫入資料庫 | 資料庫比較版本，拒絕過時寫入；介面只接受最新目標的確認 |
| 第一次開啟尚未完成就關閉 | 尚無裝置列時，停止可能沒有留下持久狀態 | OFF 也建立停止版本，擋住遲到的初次註冊 |
| iPhone 設定讀取失敗 | 選用設定錯誤可能被當作未開放 | 保持「未確認／可重試」，不把網路失敗當作功能關閉 |
| 第一個或唯一時間區塊 | 規劃器略過第一區塊 | 已在時間前報到／啟用且仍具資格時，第一區塊也可派送 |

## 2. 堂次與模式的決定方式

新增 `ReminderTarget` 四種互斥目標：`formal`、`admin-test`、`rehearsal`、`none`。這是內部型別，不是要求同工理解的新操作介面。

| 目標 | 來源 | 伺服器必須確認 |
|---|---|---|
| 正式 `formal` | 完整的正式 `checkInId` 與 `checkedInService` | 報到 ID、堂次、分派、角色、登入階段、原有有效時段 |
| 管理員測試 `admin-test` | 沒有正式報到時，由管理員明確進入／切換流程所選堂次 | 既有管理員權限、功能開放、無相衝突的正式綁定 |
| 演練 `rehearsal` | 演練模式及該次演練 ID | 既有演練角色、參與及活動狀態 |
| 無目標 `none` | 沒有有效完整目標，或已確認該模式未開放 | 停止該裝置的既有綁定，不啟用另一模式 |

演練模式先解析演練目標；正常模式有完整正式報到時，以正式報到為準。只有部分正式資料時採 `none`，不猜成管理員測試。進入演練或正式報到成功時清除舊的管理員測試選擇，避免結束後自行恢復先前測試堂次。管理員重新選擇測試仍使用原本流程操作。

`app/page.tsx` 將管理員納入既有的回到前景、連線恢復及定期報到檢查。有效且未變更的正式報到不會每次把管理員正在瀏覽的流程跳回去。這不改寫 check-in API 的既有資格或截止邏輯；若 API 仍回傳過期紀錄，通知端會依資料庫確認及到期時間停止顯示「已啟用」，不以測試模式繞過。

### 開關與確認狀態分開

「震動提醒開啟」表示使用者已允許通知並保存偏好；它不能單獨代表堂次已綁定。只有伺服器回覆的模式、堂次、報到／演練 ID、意圖 ID、版本與有效時間均符合，才顯示已啟用。

畫面沿用既有提醒開關及重新檢查操作。同步時顯示「正在確認通知堂次，尚未完成同步…」；成功顯示包含堂次的確認；失敗顯示重試或有效報到不足等原因。正式流程也可看見狀態，不再被管理員測試開放條件隱藏。演練流程版面維持原有配置，狀態可由既有提醒設定查看。

暫時失敗最多採首次嘗試加 1、2、4、8 秒延遲重試。關閉、換帳號、換目標或另一分頁的新意圖會取消舊循環。已確認的資格失效不無限重試，也不改變模式。重試重用同一帳號及公鑰的已準備訂閱，避免每次重建 iPhone 訂閱或重複要求授權。

## 3. HTTP 與資料庫交易

### API 邊界

原本裝置 API 增加兩個動作，舊動作暫時保留供未升級端使用：

| 動作 | 請求要點 | 回應要點 |
|---|---|---|
| `binding-state` | 訂閱證明 | 目前版本與安全的綁定摘要；不寫入、不領取任務 |
| `sync-binding` | 訂閱證明、預期版本、意圖 ID、明確目標 | `bound / disabled / blocked / conflict`、實際版本與相符綁定 |

使用者與登入階段只能由原有伺服器驗證取得；請求不能指定他人身分、session 或伺服器時間。額外欄位、錯誤型別、無效 UUID／堂次、損壞的資料庫回應均拒絕。原有 same-origin、Production 限制及登入驗證保留。回應不傳回 endpoint、訂閱金鑰、使用者／session ID 或原始資料庫錯誤。

409 分成兩種可驗證結果：`conflict` 表示別的請求已先更新版本，只在目前意圖仍有效時重新讀取並有限重試；`blocked` 表示目前擁有者的目標不符合資格，而且舊綁定已在交易中停止。未獲有效確認時不顯示成功。權限拒絕與服務失敗分別回覆一般化的 403／503。

### 新增的資料庫狀態

`background_reminder_private.binding_versions` 是私有版本表，以 endpoint 為主鍵，保存擁有者、訂閱金鑰的 SHA-256 指紋、版本、意圖、請求目標、實際模式與結果。它不複製訂閱金鑰。既有訂閱資料仍留在原裝置表；一般使用者不能直接讀寫新表。

新增公開 RPC：

- `get_background_reminder_binding_state(...)`：唯讀查詢，驗證本人登入階段與裝置所有權；未採新版的裝置可回版本 0。
- `sync_background_reminder_binding(...)`：以預期版本進行原子切換。只有可信伺服器 `service_role` 可執行；新公開 RPC 不接受客戶端時間。

新版兩個公開綁定 RPC 不接受時間；新版綁定核心的測試時間參數僅存在私有函式。既有公開 register／take／disable 相容 RPC 仍保留服務端專用的 `p_at` 及原有執行權限，不開放給瀏覽器或一般 authenticated 身分。所有新函式沿用 `security invoker` 與固定 `search_path`，沒有新增 SECURITY DEFINER 捷徑。

### 必須成立的交易規則

1. 新版同步、相容註冊／停止及正式／管理員測試的 `take`，均先鎖參與者，再鎖 endpoint，避免同一裝置切換時交錯寫入。既有演練 `take` 保留原參與者鎖，沒有新增 endpoint 鎖。
2. 核對所有模式裝置表與版本表的擁有者／訂閱證明，包含已停用列；不能以換帳號或換金鑰接管舊 endpoint。
3. `expectedRevision` 相符才寫入；成功變更版本遞增。相同意圖與完整請求簽章的重試具有冪等性。
4. 停止競爭模式與建立新綁定在同一交易完成。合法擁有者選到不可用目標，結果是持久的 OFF／blocked，沒有舊堂繼續啟用，也沒有測試回退。
5. 同一意圖重試時若資格已失效，也會把底層裝置真正停止並更新版本，避免資格稍後恢復時舊通知復活。
6. OFF 在初次註冊前也能留下版本；晚到的舊 ON 不能蓋過。瀏覽器端並行撤銷訂閱；伺服器停止或本機取消任一獲確認可完成停止，兩者都失敗就保留清楚的重試狀態。
7. 正式與管理員測試的 `take` 在取得鎖後重新使用當下時間及有效狀態檢查。切堂後仍在等待取出的舊 claim 不能送出；已經取出或交給推播服務的通知無法召回。

### 保留原有核心及舊版相容性

3 個原有 register 與 2 個 take 函式移到既有私有 schema，核心函式內容及既有權限不重寫；公開名稱改成加入版本保護的相容入口。3 個 disable 入口也加入適當的停止保護，舊的演練清理不能誤停新正式綁定。正式／管理員停止的預設時間改成取得鎖後才取值，修正等待註冊期間使用過早時間的問題。

某個 endpoint 尚未使用新版時，原有註冊仍可用。一旦該 endpoint 採用新版版本表，舊版註冊不能重新啟用它，必須重新載入新版 App。這個限制是阻止舊分頁蓋回舊堂次所必需；需列入上線說明。

Migration 最前面比對 11 個既有函式的程式指紋、invoker、volatility 與 `search_path`，若與審查基準不同就先停止，不能硬套。這 11 個正式函式已以唯讀方式比對，與本基準一致。Migration 不自動啟用任何裝置，不修改報到、排班、角色政策、cron、Vault 或金鑰。末尾的 `NOTIFY pgrst, 'reload schema'` 只要求 PostgREST 更新 RPC 結構快取，不派送任務通知。

## 4. 任務節點與 P1 邊界

正式 `background_reminder_candidates` 移除第一區塊的 `block_number > 1` 篩除；管理員 `admin_test_blocks` 移除 `OFFSET 1`。改為第一個及唯一時間區塊也具候選資格。

以下規則維持原狀：

- 必須在節點前已報到／啟用，不補發啟用前的舊任務。
- 同一分鐘多節點仍按既有區塊去重方式處理，沒有改成每列都各送一則。
- **有效認領窗口維持 20 秒**。SQL 驗證包含恰好 20.000 秒可認領、20.001 秒不認領。
- 正式報到、派工、樓層／角色範圍、登入階段及正式截止時間維持原狀。
- 演練仍由既有啟動／結束規則管理，不新增任意 TTL。

因此本 P0 **不承諾消除所有漏發**。若派送器延遲超過 20 秒，或節點已超過正式有效時段，仍可能按原規則不派送。尤其現有主二堂正式綁定若到 12:45 截止，13:00 任務不會因本次修正自動延長通知資格。是否改窗口或截止規則需另案審查；此次沒有執行 P1。

## 5. 完整變更檔案

共 28 個檔案：7 個執行期 TypeScript／TSX、1 個 migration，其他為測試、CI、開發測試套件與文件。完整差異包含所有新增檔，並另附各變更檔的完整候選內容。

| 類別 | 檔案 | 用途 |
|---|---|---|
| 程式 | `app/page.tsx` | 明確管理員目標、正式報到同步、顯示綁定狀態 |
| 程式 | `components/notification/useBackgroundReminders.ts` | 同意與確認分離、生命週期、錯誤及重試 |
| 程式 | `lib/notifications/background-device-client.ts` | 版本協定、可信 ACK、OFF 與過時請求保護 |
| 程式／新增 | `lib/notifications/reminder-binding.ts` | 互斥目標、解析與確認比對 |
| 程式／新增 | `lib/notifications/reminder-sync-cycle.ts` | 可取消的有限重試 |
| 程式／新增 | `lib/notifications/binding-api.ts` | 可執行驗證的 HTTP／RPC 邊界 |
| 程式 | `app/api/background-reminders/device/route.ts` | 接入新版動作，保留原有外層保護 |
| 資料庫／新增 | `supabase/migrations/20261215013421_notification_binding_p0.sql` | 版本表、原子同步、相容入口及首節點 |
| SQL 測試／新增 | `supabase/tests/notification_binding_p0_verification.sql` | 版本、資格、權限、模式、邊界與停止驗證 |
| SQL 測試 | `supabase/tests/background_task_reminders_verification.sql` | 更新正式首節點預期，保留原有安全驗證 |
| SQL 測試 | `supabase/tests/admin_timeline_reminders_verification.sql` | 更新測試首節點預期 |
| 併行測試／新增 | `scripts/verify-reminder-binding-concurrency.py` | 兩條真實資料庫連線的 5 項競態驗證 |
| Node 測試／新增 | `tests/reminder-binding.test.ts` | 6 項目標與確認驗證 |
| Node 測試／新增 | `tests/background-binding-sync.test.ts` | 21 項客戶端同步／取消／OFF 驗證 |
| Node 測試／新增 | `tests/reminder-binding-api.test.ts` | 8 項伺服器邊界驗證 |
| Node 測試／新增 | `tests/background-reminder-hook.test.ts` | 11 項實際 React DOM 生命週期驗證 |
| Node 測試／新增 | `tests/reminder-sync-cycle.test.ts` | 5 項重試及取消驗證 |
| Node 測試 | `tests/admin-timeline-vibration.test.ts` | 更新明確測試堂次來源的整合保護 |
| Node 測試 | `tests/background-push.test.ts` | 更新原子綁定來源檢查，保留平台保護 |
| Node 測試 | `tests/service-rehearsal-vibration.test.ts` | 更新互斥演練模式來源檢查 |
| CI | `.github/workflows/validate.yml` | 將真併行測試加入既有可拋棄本機資料庫 job |
| 測試套件 | `package.json`、`package-lock.json` | 僅新增固定版 `jsdom`、`@types/jsdom` devDependencies |
| 文件 | `docs/admin-timeline-vibration-test.md` | 標示候選模式與首節點行為 |
| 文件 | `docs/background-task-reminders.md` | 標示首節點候選修正及仍為 20 秒 |
| 文件／新增 | `docs/notification-binding-p0-readonly.sql` | 不含個資的正式環境唯讀查核 |
| 文件／新增 | `docs/notification-binding-p0-rollback.sql` | 經核准後才可用的協調回復草案 |
| 文件／新增 | `docs/notification-binding-p0-review.md` | 本完整審查說明 |

沒有更換正式執行期套件。語音 API 與 `lib/voice`、iPhone Worker、Web Push 加密／送出、dispatch API／引擎、功能開放條件、PWA manifest、演練控制器／畫面及 check-in API 等核心檔案均與基準逐 byte 比對一致，SHA-256 清單附在驗證紀錄。首頁雖有修改，語音啟動、播放順序、男女聲、靜音相容與提示生成流程沒有改寫。核心檔案相同與自動測試通過是回歸證據，不能取代實機驗收。

## 6. 已執行驗證與限制

| 驗證 | 結果 |
|---|---|
| 基準版 Node 測試 | 305／305 通過 |
| 最終候選 Node 測試 | 356／356 通過；新增 51 項，0 skipped |
| TypeScript | `npm run type-check` 通過 |
| 正式建置 | `NEXT_TELEMETRY_DISABLED=1 npm run build` 通過，Next.js 16.2.9 |
| 變更程式 lint | 0 errors；首頁原有 15 warnings 與基準訊息完全相同，其他變更程式無警告 |
| 差異格式 | `git diff --check` 通過 |
| 本機 migration | PostgreSQL 17.12：25 個基準 migration 加本 P0 migration 通過 |
| SQL 回歸 | 全部 13 份 SQL 驗證腳本通過；新增 P0 腳本有 44 組失敗斷言，另確認實際 `service_role` 可執行公開 RPC |
| 真實併行交易 | 下列 5 項通過 |
| 回復與重套 | 未核准會拒絕；核准後停用已升級合成裝置、保留未升級裝置與派送歷史；11 個基準函式內容／ACL／設定完整還原，重套 P0 及 SQL 測試通過 |
| 正式函式基準 | 11 個函式指紋唯讀比對一致；沒有正式資料寫入 |

5 項併行測試使用兩條獨立 psql 連線、明確交易鎖與觀察到的等待狀態，不以固定睡眠時間假裝重現競態：

1. 同版本同時寫入，僅一方勝出；目前目標可重新讀取版本後收斂。
2. OFF 等待註冊完成後，使用取得鎖後的新時間停止，不能因時間過早漏停。
3. 初次 OFF 先建立停止版本，拒絕稍後抵達的初次 ON。
4. 舊堂 claim 等待 take 期間完成切堂，舊 claim 不能取出派送。
5. 兩個 worker 同時 take 同一 claim，只有一方成功。

併行程式要求 `BACKGROUND_REMINDER_LOCAL_TEST=1`，只接受本機 `localhost / 127.0.0.1` 的指定測試埠，拒絕 Vercel 環境，清除可影響連線目的地的繼承 PG 設定；沒有 HTTP 或推播呼叫，並清除合成測試資料。

### 尚未完成、不可描述成已通過的項目

本次 SQL 環境是真實 PostgreSQL，Auth 部分使用最小相容測試 schema；沒有完整 GoTrue、PostgREST、pg_cron／pg_net、Vault 與 Web Push 真實交付鏈。因此 **完整 Supabase Auth／REST／排程整合 CI 尚未執行**。既有 `verify-background-reminders-integration.mjs` 與 registration integration 的安全執行限制保留，沒有偽造 CI 環境或放寬守門條件。

iPhone／Android 實機、推播服務交付與鎖屏震動尚未驗收。單元測試中的 fetch、瀏覽器訂閱與 React DOM 環境不等同手機；SQL fixture 也不等同正式資料。

本機建立 migration 時，Supabase CLI 在產生檔案後的第三方遙測請求被自動核准審查拒絕；沒有重試該請求或繞過拒絕。後續使用離線 SQL 草案及本機 PostgreSQL 驗證。這項限制沒有被描述為遠端 migration 已完成。

## 7. 核准後必要的實機回歸

以下測試只能在核准的驗收環境執行；此次沒有為了測試對正式使用者發送通知。既有 Preview 共用正式資料庫時的 Production 保護不可移除。

| 類別 | 操作 | 通過條件 |
|---|---|---|
| 堂次 | 管理員主一堂切主二堂，待確認；正式總招主二堂報到後瀏覽主一堂 | 管理員綁最新明確目標；正式通知仍屬主二堂 |
| 首節點 | 主二堂第一個 11:00 節點；另測只有一個節點的流程 | 在節點前已啟用及具資格時收到；同分鐘不重複 |
| iPhone 背景 | 前景、切其他 App、鎖屏各跨一個任務 | 逐次記錄通知收到及震動；不以服務端接受代替 |
| OFF／ON／斷線 | ON 未完成立即 OFF；再 ON；切堂時斷線後恢復 | OFF 後停止；只確認最新意圖；未確認狀態誠實可見 |
| 帳號與多分頁 | 另一分頁關閉、換堂；登出／換帳號時有等待中的請求 | 舊請求不能蓋回或解除新帳號訂閱；權限不串用 |
| 語音啟動 | 男女聲、極簡／標準／詳細、正常音量下的靜音模式 | 先播啟動確認，再播相符任務；原有音色與順序保留 |
| 語音返回與準點 | App 內切頁、外部返回、提前及準點 | App 內不重複；外部返回依原規則播極簡；提前／準點正常 |
| 演練 | 報到、連續三個任務、勾選、管理員結束及離開 | 時間、語音、通知、勾選正常；結束停止，不恢復舊管理員測試 |
| 正式權限 | 普通同工、副總招、總招、管理員；有效報到、失效、截止 | 原有個人／樓層／角色限制不擴大，不以測試繞過失效 |

每筆記錄保留候選 SHA／版本、裝置與 OS、PWA 模式、堂次、操作／任務時間、預期結果、手機實際通知與震動結果。若延遲超過 20 秒，另記為現行窗口限制，不混成 P0 已涵蓋的保證。

## 8. 唯讀查核、導入與回復

### 可獨立審查的唯讀指令

`docs/notification-binding-p0-readonly.sql` 以 `BEGIN READ ONLY` 執行，設 10 秒 statement timeout 與 2 秒 lock timeout，最後 ROLLBACK。僅查函式指紋／執行權、近七日模式與堂次的裝置彙總、RLS／表權限。不呼叫 claim、take、register、disable 或 queue，不列 endpoint、金鑰、token、Email、手機號碼或個別 session。

可在已設定且有足夠讀取權限的連線執行：

```sh
psql "$READONLY_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -f docs/notification-binding-p0-readonly.sql
```

請用既有安全的環境變數方式提供連線，不把連線字串或金鑰貼回對話。查核檔在 migration 前後均可執行；新版本表未存在時不會直接引用它的資料。

### 導入順序草案，尚未執行

1. 審查此完整 diff 與 migration。若核准 GitHub 候選分支／PR，先確認 push 是否會自動觸發 Vercel Preview，將預覽部署納入明確授權範圍。
2. 在核准的隔離環境執行既有完整 Supabase CI、併行測試及上述實機回歸。測試結果與正式上線核准分開記錄。
3. 上線前重新唯讀核對 main SHA、正式函式指紋、實際部署與 migration 歷史；任何差異先重新審查，不能略過 fingerprint 守門。
4. 在核准時段先套資料庫 migration，再發布新版 API／App。Migration 必須由可保證單一交易的 migration 流程執行；不要逐段貼上。先確認 PostgREST 已載入新 RPC。
5. 驗證新版回覆完整 ACK、最新堂次與版本；確認舊端在尚未升級 endpoint 時仍可用，升級過的 endpoint 不會被舊分頁恢復。保留上述唯讀快照及受控驗收紀錄。

### 回復方案

`docs/notification-binding-p0-rollback.sql` 是手動候選腳本，不是自動 migration。它要求同一 SQL session 明確設定核准旗標，沒有旗標會拒絕。正式使用前需停止新綁定 API／派送並排空進行中的請求，避免回復期間新舊協定交錯。

腳本會停止已進入新版協定的 endpoint、保留原裝置與派送歷史、恢復原函式及第一節點規則、移除新 RPC／版本表；不自動重新啟用裝置。移除的版本表是新協定協調狀態，若需保留事故分析資料，應先由授權人員在受保護位置保存，不可匯出金鑰到報告。

**只回復 Vercel App 版本不夠**：已升級 endpoint 仍受資料庫的舊版註冊限制。必須協調 App 與資料庫回復，之後由使用者重新確認／開啟提醒。已經交給推播服務的通知不能召回。完整回復 SQL、基準指紋及本機回復／重套紀錄均隨候選包提供。

## 9. 審查包內容與可重現方式

審查包包含完整 unified diff、28 個變更檔的完整候選內容、migration／rollback／readonly SQL、測試與建置紀錄、保留功能 SHA-256、manifest 及本文件。沒有打包 node_modules、建置產物、正式資料列、環境變數或金鑰。

可在該基準的乾淨本機工作副本先做不落檔的差異檢查：

```sh
git apply --check ServantTimeline_P0_Complete_Diff.patch
```

經同意套用候選內容的本機副本後，程式檢查為：

```sh
npm ci
npm test
npm run type-check
NEXT_TELEMETRY_DISABLED=1 npm run build
```

SQL 測試只限可拋棄的隔離本機資料庫。其餘重現與檔案核對方法見審查包 README；不要把 SQL 測試、rollback 或 concurrency fixtures 對正式連線執行。

**目前交付的是可審查、已完成上述本機驗證的 P0 候選版。正式系統尚未套用此次修正；下一步的 GitHub／預覽／資料庫／正式部署動作，需要以此完整差異為基礎取得你的核准。**
