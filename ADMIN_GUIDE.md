# 悄悄話管理員查看聊天內容

管理員使用 Supabase 專案後台查看所有聊天室；一般聊天使用者只能讀取自己所在聊天室的訊息與媒體。

## 查看文字

開啟 Supabase 專案的 **Table Editor → messages**。文字內容在 `body` 欄位；`room_id` 是聊天室識別碼，`sender_id` 是發送者的匿名使用者識別碼。

## 查看照片與語音

開啟 **Storage → Files → chat-media**。媒體檔案依聊天室 ID 分資料夾；`messages.media_path` 對應到該檔案。這個儲存桶是私人桶，不要改成公開。

## 權限原則

網站只使用 Supabase publishable key，並由資料庫 RLS 限制一般使用者的存取範圍。Supabase secret key 不可放入 `index.html` 或 `app.js`。
