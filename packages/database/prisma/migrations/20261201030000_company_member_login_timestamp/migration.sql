-- Login activity must not mask the last change to an employee's assignment.
CREATE FUNCTION set_company_member_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  login_fields text[] := ARRAY['last_pc_login_at', 'last_app_login_at', 'last_login_ip', 'updated_at'];
BEGIN
  IF (to_jsonb(NEW) - login_fields) IS NOT DISTINCT FROM (to_jsonb(OLD) - login_fields) THEN
    NEW.updated_at := OLD.updated_at;
  ELSE
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER trg_company_members_updated_at ON "company_members";
CREATE TRIGGER trg_company_members_updated_at
  BEFORE UPDATE ON "company_members"
  FOR EACH ROW EXECUTE FUNCTION set_company_member_updated_at();
