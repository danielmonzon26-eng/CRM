-- Social posts can be marked Done: posted, or no longer needing attention. Anyone on the
-- team can do it, as with other marketing items; approving still needs an admin.
alter table public.social_posts drop constraint if exists social_posts_status_check;
alter table public.social_posts add constraint social_posts_status_check
  check (status in ('requested', 'waiting_approval', 'approved', 'done'));

-- As in 0032, except a post marked Done keeps who approved it and when.
create or replace function public.social_posts_approval()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin boolean := auth.uid() is null or public.is_admin();
begin
  -- Editing an approved post's content needs approving again, unless an admin made the edit.
  if tg_op = 'UPDATE' and old.status = 'approved' and new.status = 'approved' and not v_admin
     and (new.title is distinct from old.title or new.caption is distinct from old.caption
          or new.image_path is distinct from old.image_path) then
    new.status := 'waiting_approval';
  end if;

  if new.status = 'approved' then
    if tg_op = 'INSERT' or old.status <> 'approved' then
      if not v_admin then
        raise exception 'Only an admin can approve posts.' using errcode = '42501';
      end if;
      new.approved_by := auth.uid();
      new.approved_at := now();
    end if;
  elsif new.status = 'done' and tg_op = 'UPDATE' then
    new.approved_by := old.approved_by;
    new.approved_at := old.approved_at;
  else
    new.approved_by := null;
    new.approved_at := null;
  end if;

  if new.status = 'waiting_approval' and (tg_op = 'INSERT' or old.status <> 'waiting_approval') then
    new.submitted_at := now();
    new.review_note := null;
  end if;
  return new;
end;
$$;
revoke all on function public.social_posts_approval() from public, anon;
