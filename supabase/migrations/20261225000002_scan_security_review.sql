-- Security review of scan reading (docs/security/scan-reading.md, SR-1).
-- Signed upload URLs can't cap an object's size below the bucket limit (25 MB), and a picture
-- that was uploaded but never checked (abandoned target, or a photo set whose finish step never
-- ran) had no row counting it. Also, a student can delete a sources row directly (read/delete
-- policy) and leave its file behind, uncounted. So the 100 MB storage limit now also counts the
-- bytes really stored under the student's folder, read from storage.objects.
-- Additive only: one new function, callable only by the server (secret key).

create or replace function public.storage_bytes_used(p_user_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  -- Range on the (bucket_id, name) index instead of LIKE, so a generic plan still uses it.
  -- '0' is the character after '/', so this is exactly the names starting with '<user>/'.
  select coalesce(sum(coalesce((o.metadata ->> 'size')::bigint, 0)), 0)::bigint
    from storage.objects o
   where o.bucket_id = 'sources'
     and o.name collate "C" >= p_user_id::text || '/'
     and o.name collate "C" < p_user_id::text || '0';
$$;

revoke all on function public.storage_bytes_used(uuid) from public, anon, authenticated;
grant execute on function public.storage_bytes_used(uuid) to service_role;
