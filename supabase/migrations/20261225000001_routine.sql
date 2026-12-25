-- Fixed weekly routine (training days, rest day, trips), the chosen AI model, and burned calories per workout.
alter table settings
  add column routine jsonb not null default '{"training_weekdays": [1, 3, 5], "rest_weekday": 0, "session_minutes": 60, "trips": []}'::jsonb,
  add column ai jsonb not null default '{"provider": "claude", "model": null}'::jsonb;

alter table workouts add column kcal int;

-- Today's stored plan was made for the old week: let the app build it again.
-- (current_date is UTC, which can be a day ahead of the phone.)
delete from daily_plans where date >= current_date - 1;
