# 背景任務震動｜上線準備（功能保持停用）

## 實機與隔離驗證
- PR #54 的 iPhone 開關觸覺回饋、#55 的 PWA 系統通知、#56 的單次與三次鎖屏推播均由管理員實測成功。這不保證所有裝置或通知設定都會震動。
- CI 45719337175 完整通過：CLI migration 候選實際套用、RLS 與 RPC 授權、Auth 登入/登出、REST 裝置註冊、併行認領、RFC8291 加密/解密、正式 worker 通知、撤銷及 10 秒 pg_cron 相容性。安全 advisors 無發現問題。Apple transport 在 CI 使用替身，不會發送真實通知。
- 將 CLI 產生的檔名 `20261125231112_background_task_reminders.sql` 納入正式 migrations，移除重複 staged 定義。新增短效簽章及 Vault/pg_net 串接測試，需要重新通過 CI。這不代表已套用至正式資料庫。
- 僅在 CI 的臨時 Supabase 啟用電子郵件登入 provider；全域禁止自行註冊維持不變。正式 config.toml 與 Auth 不變。

## 行為與安全
- 沿用震動開關，iOS 主畫面 Web App 須明確同意通知；不增加震動長度或次數。只有 Apple 合法端點；不覆蓋非本系統的 worker。Android 及語音助理原有行為保持。
- 裝置綁定有效登入工作階段、實際報到、分派與堂次截止；最長 12 小時。每次規劃與 take 重驗證。未確認角色不發送。副總招限制三樓範圍。撤銷保留去重記錄，跨帳號接管拒絕。404/410 停用相符的失效訂閱。
- 資料表 RLS 和函式權限僅允許可信伺服器。排程與 Vault 私有函式限資料庫 owner。Web Push 使用固定 web-push 3.6.7 AES128GCM；推播資料仍含日期、堂次及任務到點時間；顯示僅保留堂次、時間及「任務到點」，以標題區分正式、演練、管理員測試及模擬。無姓名、電話等個資。
- P0 候選納入第一個／唯一任務區塊，仍只認領原 20 秒有效窗口內、報到及同意之後的任務；同裝置、堂次、任務分鐘唯一，take 原子更新；不重送結果不明的請求。HTTP 2xx 只表示推播服務接受。候選未正式套用，完整範圍與回歸驗收見 `notification-binding-p0-review.md`。
- pg_net 的佇列可能由具 SQL 連線權限的角色讀取；不將長期秘密作為 HTTP bearer 傳送。Vault 只用來在資料庫內產生專用 HMAC-SHA256 簽章，有效 30 秒（允許 5 秒未來時間誤差）。API 驗證固定用途及時間，不接受指定收件人、任務、時鐘。短窗內重放仍受資料庫到點及唯一鍵保護；不能把簽章視為完全不可重放。正式 net、vault、私有 schema 不得暴露在 Data API，需審查資料庫 LOGIN 角色及 Vault 存取權限。不要假設可以在託管 Supabase 撤銷 extension owner 授予的 PUBLIC 權限。
- Cron 每 10 秒檢查台北服事時段及待傳送任務；無任務不呼叫 Vercel。仍需監控 DB 工作與紀錄量，不承諾零成本。已交付系統通知無法召回，離線時撤銷可能需要重試。

## 部署與回復
1. PR 的完整 CI（含 migration、Vault/pg_net rollback-only 測試與 security advisors）通過後審閱，未核准前不合併。
2. 預覽與正式共用資料庫，故正式註冊及 dispatch 僅允許 production 環境，功能旗標預設停用；不可為實測開放共用資料庫。需另行核准隔離測試環境或管理員限定的正式驗收計畫。
3. 審查 extension 狀態、Data API exposed schemas、登入角色及成本。migration 只建立表和函式，不會啟用 extension、建立 cron job 或送通知。正式網址配置（第 4 項）必須在派送網址遷移之前完成。以核准的部署流程套用 migration，再驗證 migration 歷史、RLS 和安全 advisors。
4. **網址遷移前置條件**：若正式排程已運作，先在正式 Vault 設定唯一的 `background_reminder_dispatch_url` 為 `https://servant-timeline.vercel.app/api/background-reminders/dispatch`，只查驗名稱、數量及網址比對結果，不輸出密鑰。遷移前仍使用原固定網址；遷移後缺少或重複配置、不在精確 HTTPS 白名單內的網址均停止派送，沒有正式站預設值。正式／QA 專案不得共用簽章或 VAPID 金鑰。QA Vault 網址必須為 `https://servant-timeline-qa.vercel.app/api/background-reminders/dispatch`，先確認目標專案及網址，再開啟排程。以安全管理介面設定專用 VAPID 金鑰及獨立 HMAC secret（Vercel `BACKGROUND_REMINDER_DISPATCH_SECRET` 與 Vault `background_reminder_dispatch_secret` 同一環境內一致）；不得輸出值。未啟用正式提醒的環境保持旗標關閉。
5. 獨立核准後啟用 pg_cron、pg_net；確認 Vault 可用及 queue 權限，建立名為 `background-task-reminders` 的 job（`10 seconds`，執行 `select background_reminder_private.queue_due_dispatch();`）。在明確授權的實機驗收範圍內才啟用旗標；驗證同一裝置原主畫面圖示、權限、報到、換堂、開關、登出、任務取消、服事結束、離線及前景/鎖屏重複提示、真實延遲與負載。通過後再擴大使用。
6. 停用順序：關閉旗標並停止 job，必要時撤銷裝置。既有語音與報到不依賴本功能。保留去重資料，待審閱後依保存政策清理失效訂閱及 cron 歷史。不要擅自 drop extension 或刪除其他 job。

## 測試方法
`supabase/tests/background_task_reminders_verification.sql` 由本地 migration 安裝後執行，測試資料在交易內回復。`scripts/verify-background-reminders-integration.mjs` 只允許 GitHub Actions 臨時 loopback Supabase；使用真實 Auth/REST、加密及 worker，但 Apple fetch 為測試替身。Vault/pg_net 使用虛構隨機秘密在同一 transaction 建立並驗證待送標頭，最後 rollback（HTTP 請求只在 commit 後開始）。比對 SQL 與 Node 簽章及到期。不得連接正式資料庫或印出秘密、訂閱及授權標頭。

目前：尚未合併、尚未套用正式 migration、未設定正式環境秘密、未啟用正式排程。

## 管理員預覽實機驗收
預覽限定原有震動開關（同一 PersonalPreferencesCards、useBackgroundReminders、正式 worker 與 aes128gcm 發送器）。僅指定 PR 分支、VERCEL_ENV=preview、ENABLE_BACKGROUND_REMINDER_PREVIEW=true、獨立 BACKGROUND_PREVIEW_VAPID_* 金鑰且伺服器驗證 admin 才開放；正式 API 不放行。手機端授權後可手動啟動 +15/+30/+45 秒三則標記為模擬的加密通知，不需報到，不寫入任何正式提醒資料，不啟用 Cron。每次發送重新確認管理員角色；關閉震動開關透過實際瀏覽器 unsubscribe 停止接收，404/410 停止本輪。已送出通知不能撤回；這是有界 after 測試而非可持久化/跨執行程序撤銷的正式排程，限流只在單一程序。真實排程與 DB 撤銷仍依正式 CI 及後續核准驗收。不得把此測試通過視為正式 Cron 已上線。

## 單一震動開關（PR #76 接續）
- 新裝置預設關閉；舊偏好只在同帳號明確同意且 OS 通知仍授權時恢復。點原開關直接授權，完成訂閱及同意後才開啟；拒絕或失敗維持關閉，不再顯示第二個啟用背景通知按鈕。返回前景時檢查通知授權，撤銷則關閉並清理舊訂閱。
- Android 支援網頁震動的裝置可先依同一開關授權前景震動；Android 背景 Web Push 尚未開放，現有 Apple 端點白名單、正式／演練派送授權及資料庫規則不變。後續須針對 Chrome 的確切 HTTPS 端點、資料庫允許清單、通知及前景去重進行驗證後才開放。
- 實機待測：首次允許、拒絕、關閉 OS 通知後返回、快速連點、登出／切換帳號、重開 App、前景及鎖屏三次任務。

## Android Chrome 推播相容性（第一階段，保持停用）
- Google Web Push 範例採 `https://fcm.googleapis.com/fcm/send/…`（https://web.dev/articles/push-notifications-server-codelab）。僅允許此精確 HTTPS 主機與路徑、單一路徑 token（英數、冒號、底線、連字號），仍限制 2048 字元、P-256 與 auth key、無 query/fragment/port/userinfo/空白/控制字元。不得允許任意網域或轉址。
- 共用 VAPID/aes128gcm 派送器新增明確 allowFcm 參數，預設 false；既有正式、管理員、演練、預覽 API 暫仍只接受 Apple，沒有 Android 開放旗標或正式網路傳送。CI 使用模擬 HTTP 傳輸、實際本地 Auth/REST、加解密、worker 與三模式派送驗證（演練混合 Apple/FCM）。
- `supabase/staged/android_background_push_endpoints.sql` 是待驗證 migration 候選，僅修改三個 endpoint constraints 和三個註冊 RPC 的 endpoint 條件，保留原 RLS、授權、報到、去重、排程。暫時 CI 用 Supabase CLI 產生名稱並套用在 disposable DB；CI 通過後才將生成的正式檔名提交並移除暫時步驟。未套用任何正式 DB。
- 下一階段才接入伺服器獨立 rollout、裝置註冊與取消訂閱、單一開關及前景／鎖屏同任務去重；不支援的 Android 瀏覽器保留前景模式。Google Chrome 真機的通知、震動、通知權限、勿擾模式與電池限制必須分開驗收。

## Android Chrome 第二階段（rollout 預設關閉）
- CI 47588499599 已驗證 endpoint migration、加密 transport、Auth/REST、RLS、worker 及安全 advisors；將 CLI 生成檔名 `20261206003452_android_background_push_endpoints.sql` 納入正式 migrations，刪除 staged 檔及臨時 CI 步驟。此操作不修改正式 DB。
- 新增伺服器 `ENABLE_ANDROID_BACKGROUND_PUSH`（預設 false），仍受 production 環境及各既有正式／管理員／演練旗標、權限限制。GET Android config、POST register、dispatcher 均檢查；disable 即使旗標關閉仍可撤銷。預覽 API 保持 Apple-only。不得在共用正式 DB 的 preview 啟用。
- Android Chrome 選擇背景推播後沿用原開關直接訂閱，驗證 FCM endpoint，OS 授權與本機同意完成才開啟；舊 foreground-only 同意不自動升級，使用者可重新開啟。若確認背景功能未開放，先清理舊訂閱再允許前景模式。設定/準備失敗不冒充已啟用背景通知。
- 任務震動採互斥傳輸：push 同意時全程由 server/worker 發送，不依可見性或延遲自動改用 navigator.vibrate；foreground-only 仍使用原本網頁震動。保留報到、崗位掃描等觸覺回饋及語音助理。Worker 只對 Android 請求單次短震動 200ms；iPhone 選項不變，實際震動依通知渠道、裝置/勿擾設定。此策略避免同一任務前景 timer 與背景 push 重複，但網路/OS 阻擋時可能漏送，不能保證 100% 準點或震動；不做不安全的延遲後備重送。
- 尚待新 CI 及獨立 QA Chrome 真機驗收，再另行核准 migration、rollout。真機驗收需記錄前景/背景/鎖屏、三任務、權限拒絕/撤銷、重新開啟、登出、同一任務去重與演練結束。

- 補充回歸測試：同一通知在 Android worker 請求 200ms 震動，iPhone 不新增 vibrate 屬性；Android 暫時性設定讀取錯誤保留原同意並提示重試，不誤認為 rollout 關閉；撤銷失敗重試成功後重新讀取設定。
