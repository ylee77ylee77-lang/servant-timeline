-- Disposable verification; the generated candidate must already be installed.
begin;
do $$
declare ep text;
begin
  if not background_reminder_private.valid_push_endpoint('https://web.push.apple.com/fixture-a')
     or not background_reminder_private.valid_push_endpoint('https://fcm.googleapis.com/fcm/send/fixture:APA91-test')
     or has_function_privilege('anon','background_reminder_private.valid_push_endpoint(text)','execute')
     or has_function_privilege('authenticated','background_reminder_private.valid_push_endpoint(text)','execute')
     or not has_function_privilege('service_role','background_reminder_private.valid_push_endpoint(text)','execute')
  then raise exception 'Provider allowlist or grants incorrect'; end if;
  foreach ep in array array[
    'http://fcm.googleapis.com/fcm/send/token',
    'https://fcm.googleapis.com.evil.invalid/fcm/send/token',
    'https://fcm.googleapis.com@evil.invalid/fcm/send/token',
    'https://user@fcm.googleapis.com/fcm/send/token',
    'https://fcm.googleapis.com:443/fcm/send/token',
    'https://fcm.googleapis.com/fcm/send/',
    'https://fcm.googleapis.com/fcm/send/a/b',
    'https://fcm.googleapis.com/fcm/send/a%2Fb',
    'https://fcm.googleapis.com/fcm/send/a?b=c',
    'https://fcm.googleapis.com/fcm/send/a#b',
    'https://fcm.googleapis.com/fcm/send/a'||chr(10),
    'https://web.push.apple.com/test'||chr(10),
    'https://fcm.googleapis.com/v1/projects/test/messages:send',
    'https://fcm.googleapis.com/fcm/send/'||repeat('x',2048)
  ] loop
    if background_reminder_private.valid_push_endpoint(ep) then raise exception 'Unsafe endpoint accepted'; end if;
  end loop;
end;
$$;
rollback;
