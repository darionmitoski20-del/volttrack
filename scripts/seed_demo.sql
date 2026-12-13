-- VoltTrack — fill the DEMO company ("VoltTrack Demo") with realistic data and
-- remove the real project name Dunellen from it. Touches only the demo company.
-- Safe to run again: the crew is created once; hours/timesheets for the two
-- weeks are rebuilt for the made-up crew only.
do $$
declare
  c uuid; tz text; owner_id uuid;
  wk date; d date; i int; k int;
  crew uuid[] := '{}'; u uuid; nm text; em text;
  names text[] := array['Mike Torres','Jake Sullivan','Carlos Rivera','Danny Kowalski','Luis Ortega','Ryan Mitchell'];
  rates numeric[] := array[42,38,36,34,32,30];
  s_riv uuid; s_oak uuid; s_lin uuid; s_main uuid; s_west uuid; s_cedar uuid;
  sites uuid[]; st uuid; t_in timestamptz; t_out timestamptz; mins int; reg int; ot int;
  r record; col record; sch uuid;
begin
  select id, timezone into c, tz from companies where name = 'VoltTrack Demo' order by created_at limit 1;
  if c is null then raise exception 'demo company missing'; end if;

  -- ---------------------------------------------------------------- 1. no Dunellen anywhere
  update job_sites set name = 'Westfield Elementary', client_name = 'Summit General Contractors',
         address = '40 Elm Street, Westfield, NJ', status = 'active', estimated_hours = 1200, budget_amount = 185000
   where company_id = c and name ilike '%dunellen%';
  -- every text / json column of every demo-company row (and plan rows of demo plan versions)
  for col in
    select tc.table_name, tc.column_name, tc.data_type,
           exists(select 1 from information_schema.columns x where x.table_schema='public' and x.table_name=tc.table_name and x.column_name='company_id') as has_company,
           exists(select 1 from information_schema.columns x where x.table_schema='public' and x.table_name=tc.table_name and x.column_name='version_id') as has_version,
           exists(select 1 from information_schema.columns x where x.table_schema='public' and x.table_name=tc.table_name and x.column_name='job_site_id') as has_site
    from information_schema.columns tc
    join information_schema.tables t on t.table_schema = tc.table_schema and t.table_name = tc.table_name and t.table_type = 'BASE TABLE'
    where tc.table_schema = 'public' and tc.data_type in ('text', 'character varying', 'jsonb', 'json')
  loop
    if not (col.has_company or col.has_version or col.has_site) then continue; end if;
    begin
    execute format(
      'update public.%I set %I = (replace(replace(replace(replace(replace(replace(replace(replace(%I::text,
          ''John P. Faber Elementary School'', ''Westfield Elementary School''), ''JOHN P. FABER'', ''WESTFIELD''), ''Faber'', ''Westfield''),
          ''400 High Street'', ''40 Elm Street''), ''08812'', ''07090''), ''Dunellen'', ''Westfield''), ''DUNELLEN'', ''WESTFIELD''), ''dunellen'', ''westfield''))::%s
       where %I::text ilike any (array[''%%dunellen%%'', ''%%faber%%'', ''%%400 High Street%%'']) and %s',
      col.table_name, col.column_name, col.column_name, col.data_type, col.column_name,
      case when col.has_company then format('company_id = %L', c)
           when col.has_version then format('version_id in (select id from public.plan_versions where company_id = %L)', c)
           else format('job_site_id in (select id from public.job_sites where company_id = %L)', c) end);
    exception when others then raise notice 'skip %.%: %', col.table_name, col.column_name, sqlerrm;
    end;
  end loop;

  -- ---------------------------------------------------------------- 2. job sites
  select id into s_west  from job_sites where company_id = c and name = 'Westfield Elementary' limit 1;
  select id into s_riv   from job_sites where company_id = c and name = 'Riverside High School' limit 1;
  select id into s_oak   from job_sites where company_id = c and name = 'Oak Street Medical Office' limit 1;
  select id into s_lin   from job_sites where company_id = c and name = 'Lincoln Elementary Gym' limit 1;
  select id into s_main  from job_sites where company_id = c and name = 'Main Street Retail Center' limit 1;
  select id into s_cedar from job_sites where company_id = c and name ilike 'Cedar Grove%' limit 1;
  update job_sites set status = 'active' where id in (s_riv, s_oak, s_lin, s_main);
  update job_sites set estimated_hours = coalesce(estimated_hours, 640), budget_amount = coalesce(budget_amount, 96000)
   where company_id = c and status in ('active', 'planned');
  sites := array_remove(array[s_riv, s_oak, s_lin, s_main, s_west], null);

  -- ---------------------------------------------------------------- 3. crew (made-up people, no login)
  for i in 1..array_length(names, 1) loop
    nm := names[i]; em := lower(replace(nm, ' ', '.')) || '@crew.volttrack-demo.app';
    select id into u from auth.users where email = em;
    if u is null then
      u := gen_random_uuid();
      insert into auth.users (instance_id, id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_anonymous)
      values ('00000000-0000-0000-0000-000000000000', u, 'authenticated', 'authenticated', em,
              '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', nm), now(), now(), false);
    end if;
    insert into profiles (id, full_name, email) values (u, nm, em)
      on conflict (id) do update set full_name = excluded.full_name, email = excluded.email;
    insert into company_members (company_id, user_id, role, status) values (c, u, 'employee', 'active')
      on conflict (company_id, user_id) do update set role = 'employee', status = 'active';
    insert into employee_rates (company_id, user_id, hourly_rate) values (c, u, rates[i])
      on conflict (company_id, user_id) do update set hourly_rate = excluded.hourly_rate;
    crew := crew || u;
  end loop;
  -- rates for the demo people too
  insert into employee_rates (company_id, user_id, hourly_rate)
    select c, m.user_id, 40 from company_members m where m.company_id = c and m.user_id <> all(crew)
    on conflict (company_id, user_id) do nothing;

  -- assignments: two or three crew per site
  for i in 1..array_length(crew, 1) loop
    insert into job_site_assignments (company_id, job_site_id, employee_id) values (c, sites[1 + (i - 1) % array_length(sites, 1)], crew[i])
      on conflict do nothing;
    insert into job_site_assignments (company_id, job_site_id, employee_id) values (c, sites[1 + i % array_length(sites, 1)], crew[i])
      on conflict do nothing;
  end loop;

  -- ---------------------------------------------------------------- 4. hours: last week + this week
  delete from breaks where company_id = c and employee_id = any(crew);
  delete from time_entries where company_id = c and employee_id = any(crew);
  delete from timesheets where company_id = c and employee_id = any(crew);
  wk := date_trunc('week', (now() at time zone tz))::date;   -- this Monday
  for k in 0..1 loop
    for i in 1..array_length(crew, 1) loop
      mins := 0;
      for d in select generate_series(wk - 7 * k, wk - 7 * k + 4, interval '1 day')::date loop
        exit when d > (now() at time zone tz)::date;
        st := sites[1 + ((i * 3 + extract(doy from d)::int + (i * extract(dow from d)::int) % 4) % array_length(sites, 1))];
        t_in := (d + time '07:00' + ((i % 3) * interval '15 min')) at time zone tz;
        t_out := t_in + interval '8 hours 30 min' + case when i <= 2 then interval '1 hour 30 min' else interval '0' end
                 + ((i * 5 + extract(day from d)::int) % 3 - 1) * interval '30 min';
        if d = (now() at time zone tz)::date then
          null;  -- today: the crew on site is added below
        else
          insert into time_entries (company_id, employee_id, job_site_id, clock_in, clock_out, status, employee_note)
          values (c, crew[i], st, t_in, t_out, 'completed',
                  (array['Rough-in, 2nd floor classrooms','Pulled wire to panel LP-2','Set boxes and mud rings','Trim-out: devices and plates','Lighting fixtures L2 / L4','Fire alarm devices'])[1 + (i + k + extract(day from d)::int) % 6])
          returning id into sch;
          insert into breaks (company_id, time_entry_id, employee_id, started_at, ended_at)
          values (c, sch, crew[i], t_in + interval '5 hours', t_in + interval '5 hours 30 min');
          mins := mins + extract(epoch from t_out - t_in)::int / 60 - 30;  -- 30 min lunch
        end if;
      end loop;
      reg := least(mins, 2400); ot := greatest(mins - 2400, 0);
      if k = 1 then
        insert into timesheets (company_id, employee_id, week_start, week_end, regular_minutes, overtime_minutes, status, submitted_at, reviewed_at, reviewed_by)
        values (c, crew[i], wk - 7, wk - 1, reg, ot, 'approved', (wk - 2)::timestamp at time zone tz, (wk - 1)::timestamp at time zone tz,
                (select user_id from company_members where company_id = c and role = 'owner' order by created_at limit 1));
      elsif i <= 3 then
        insert into timesheets (company_id, employee_id, week_start, week_end, regular_minutes, overtime_minutes, status, submitted_at)
        values (c, crew[i], wk, wk + 6, reg, ot, 'submitted', now() - interval '2 hours');
      end if;
    end loop;
  end loop;

  -- crew on site right now
  for i in 1..4 loop
    insert into time_entries (company_id, employee_id, job_site_id, clock_in, status)
    values (c, crew[i], sites[1 + (i - 1) % array_length(sites, 1)], now() - interval '3 hours' - (i * interval '10 min'), 'active')
    on conflict do nothing;
  end loop;

  -- ---------------------------------------------------------------- 5. materials
  delete from materials where company_id = c and added_by = any(crew);
  insert into material_categories (company_id, name) values (c, 'Wire & cable'), (c, 'Conduit & fittings'), (c, 'Devices'), (c, 'Lighting'), (c, 'Boxes')
    on conflict do nothing;
  insert into materials (company_id, job_site_id, added_by, category_name, name, quantity, unit, price, clock_in)
  select c, x.site, x.who, x.cat, x.nm, x.q, x.unit, round(x.price / x.q, 2), now() - (x.ago || ' days')::interval
  from (values
    (s_west, crew[1], 'Wire & cable',       'THHN #12 copper, 500 ft spool (black / white / green)', 6, 'pcs', 1284.00, 6),
    (s_west, crew[2], 'Conduit & fittings', '3/4" EMT, 10 ft sticks',                                 120, 'pcs', 1068.00, 5),
    (s_west, crew[2], 'Devices',            '20A tamper-resistant duplex receptacle, white',           80, 'pcs', 312.00, 4),
    (s_riv,  crew[3], 'Devices',            '20A GFCI receptacle, tamper-resistant',                   24, 'pcs', 528.00, 3),
    (s_riv,  crew[3], 'Boxes',              '4" square box 2-1/8" deep with mud ring',                 150, 'pcs', 645.00, 3),
    (s_oak,  crew[4], 'Lighting',           '2x4 LED troffer, 4000K',                                  36, 'pcs', 3420.00, 2),
    (s_main, crew[5], 'Wire & cable',       'MC cable 12/2 aluminum, 250 ft coil',                     8, 'pcs', 1176.00, 2),
    (s_lin,  crew[6], 'Conduit & fittings', '3/4" EMT set-screw connectors (bag of 50)',               10, 'pcs', 189.50, 1),
    (s_main, crew[1], 'Devices',            'Single-pole switch 20A, white',                           60, 'pcs', 171.00, 1)
  ) as x(site, who, cat, nm, q, unit, price, ago)
  where x.site is not null;

  -- ---------------------------------------------------------------- 6. inspections + schedule
  delete from inspections where company_id = c and inspector in ('R. Alvarez', 'T. Nguyen');
  insert into inspections (company_id, job_site_id, type, inspection_date, inspection_time, inspector, status, assignee_ids)
  values (c, s_riv, 'Above ceiling', (now() at time zone tz)::date + 3, '09:00', 'R. Alvarez', 'scheduled', array[crew[1], crew[3]]),
         (c, s_oak, 'Final', (now() at time zone tz)::date + 6, '13:30', 'T. Nguyen', 'scheduled', array[crew[4]]);
  delete from schedule_crew where company_id = c and day = (now() at time zone tz)::date + 2;
  delete from schedule_sites where company_id = c and day = (now() at time zone tz)::date + 2;
  for i in 1..3 loop
    insert into schedule_sites (company_id, day, job_site_id, start_time, note, sent_at)
    values (c, (now() at time zone tz)::date + 2, sites[i], time '07:00', (array['Bring the lift. Ceiling grid is up.','Panel LP-2 terminations','Trim-out rooms 220-226'])[i], now())
    returning id into sch;
    insert into schedule_crew (schedule_id, company_id, day, user_id)
    values (sch, c, (now() at time zone tz)::date + 2, crew[2 * i - 1]), (sch, c, (now() at time zone tz)::date + 2, crew[2 * i]);
  end loop;
end $$;

select (select count(*) from company_members m join companies co on co.id = m.company_id where co.name = 'VoltTrack Demo') as members,
       (select count(*) from time_entries t join companies co on co.id = t.company_id where co.name = 'VoltTrack Demo' and t.status = 'active') as on_site_now,
       (select count(*) from job_sites j join companies co on co.id = j.company_id where co.name = 'VoltTrack Demo' and j.name ilike '%dunellen%') as dunellen_sites;
