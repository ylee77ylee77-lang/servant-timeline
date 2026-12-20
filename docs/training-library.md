# 總招訓練資料（Phase 1）

入口：登入後報到頁的報到操作下方，左側「訓練資料」直接顯示置頂優先的兩份最新發布資料，可快速下載／開啟影片；展開全部後在同頁全寬瀏覽、搜尋或管理。右側「服事公告」暫未啟用。頂部重要公告提示及實際公告發布留待第二階段，不提供模擬公告。不需要完成報到、不受堂次時間及教會 Wi-Fi 限制。原 /training 深連結保留。
沿用已啟用的 coordinator/admin 角色；一般同工和未啟用帳號不可讀取。管理員可新增、編輯名稱/分類/日期/說明、置頂、更新檔案版本、下架、重新發布。舊版本保留，並明示最新版本。
一份資料對應一份檔案或 HTTPS 影片連結；同一次訓練可以用相同日期/分類上傳多份資料。
PDF、圖片可查閱；Excel (.xlsx/.xls/.csv)、Word、PPT 等可下載後用相容 App 開啟。每份檔案最多 25 MiB。Office 文件不傳給第三方預覽服務；不允許 HTML、SVG、巨集啟用的 OOXML 等其他格式。
檔案直接傳至 Supabase 私有 Storage，避免經過 Vercel Functions 的 request body 上限。Storage RLS 與 Database RLS 同時限制存取；版本發布使用 invoker RPC，沒有服務角色金鑰在前端。
正式資料庫尚未套用 migration；先在獨立 QA project 測試。正式發布前需核准 migration 與合併，再驗證。
下架不是刪除；訓練檔案及其歷史版本保留。若既有使用者已下載或分享過內容，系統無法撤回。
Rollback: revert UI commit first. Keep new tables and private bucket intact to prevent file loss; export/backup materials before any separately authorized destructive cleanup.

## 實機驗收
- 報到頁左訓練資料右服事公告，沒有另頁切換；報到與演練按鈕維持原位。管理員展開後新增 PDF 及 XLSX，設定日期、分類、置頂；總招直接查閱/下載。
- 320–430px 手機寬度：長名稱可換行，兩欄不溢出，展開後表單/搜尋使用全寬；未完成表單收合再展開仍保留。
- 搜尋、分類、空狀態與網路失敗訊息。
- 更新 Excel 新版，確認版號 2、既有版本 1 可查閱、最新版本優先。
- 管理員下架，總招重新整理後看不到該文件也無法取得檔案；重新發布後恢復。
- 總招不可發布/更新/下架，普通同工無入口且直接網址拒絕。
- iPhone Safari/PWA 驗證 PDF 多頁、Excel 下載及相容 App 開啟；避免在正在服事的流程頁操作資料。
- 測試資料只放 QA，正式上線後重新上傳正式資料。
