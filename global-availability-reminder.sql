begin;
-- One transaction groups every eligible room into one job per authorized physician.
-- Select from the database, so the current UI filters or manual selection cannot omit rooms.
create function public.ra_remind_available() returns integer language plpgsql security definer set search_path='' as $$
declare r ra.rooms; total integer:=0;
begin
 if not ra.is_admin() then raise exception 'Administration requise'; end if;
 for r in select * from ra.rooms where not booked and not withdrawn and not draft and deleted_at is null
  and day>=(now() at time zone 'America/Toronto')::date order by id for update loop
  perform ra.announce(r,'relaunch');
  total:=total+1;
 end loop;
 if total=0 then raise exception 'Aucune priorité libre à venir'; end if;
 perform ra.touch('availability_reminder',jsonb_build_object('rooms',total));
 return total;
end$$;
revoke all on function public.ra_remind_available() from public,anon,authenticated;
grant execute on function public.ra_remind_available() to authenticated;
commit;
