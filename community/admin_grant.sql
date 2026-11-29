-- Run after 1562602410@qq.com has registered and confirmed the email.
update public.profiles
set role = 'admin'
where id = (
  select id from auth.users where lower(email) = lower('1562602410@qq.com')
);
