# 别哭社区服务

服务端使用 Supabase Auth 与 PostgreSQL。迁移文件位于 `migrations/001_community.sql`。账号邮箱验证、密码哈希和会话由 Supabase Auth 管理；帖子、评论、点赞由数据库行级权限隔离。

部署步骤：
1. 创建 Supabase 项目，在 SQL Editor 运行迁移。
2. 在 Auth 中启用邮箱注册、邮箱验证，并配置 SMTP。
3. 在项目根目录 `.env.local` 配置 `VITE_COMMUNITY_URL` 与 `VITE_COMMUNITY_ANON_KEY`，值为项目 HTTPS URL 和公开 anon/publishable key。禁止使用 service-role key。
4. 重建 EXE/APK。未配置时客户端明确显示“社区尚未开放”。

上线前验证：用两个测试账号注册、验证邮箱、登录、发布、评论、点赞；第二个账号不能删除第一个账号的帖子；退出后不能写入。还需要实际托管环境下的邮件投递、滥用限流与内容管理验证。本项目尚未完成公开部署，不应将编译通过描述为社区上线完成。
