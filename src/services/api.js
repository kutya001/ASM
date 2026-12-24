import { createClient } from "@supabase/supabase-js";

// ========================
// SUPABASE CLIENT
// ========================

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error("Missing Supabase URL or Anonymous Key in environment variables.");
}

export const supabase = createClient(SUPABASE_URL || "", SUPABASE_ANON_KEY || "");

// ========================
// FIELD MAPPINGS (DB snake_case ↔ App PascalCase)
// ========================

const FIELD_MAPS = {
  users: {
    id: "ID", username: "Username",
    name: "Name", phone: "Phone", role: "Role", status: "Status",
    organization_id: "OrganizationID", created_at: "CreatedAt",
    last_login_at: "LastLoginAt",
  },
  records: {
    id: "ID", client_name: "ClientName", phone: "Phone", car_number: "CarNumber",
    brand_id: "BrandID", model_id: "ModelID", master_id: "MasterID",
    start_time: "StartTime", end_time: "EndTime", status: "Status",
    services_json: "ServicesJSON", additional_services: "AdditionalServices",
    total_amount: "TotalAmount", comment: "Comment", is_paid: "IsPaid",
    organization_id: "OrganizationID",
  },
  services: {
    id: "ID", name: "Name", price: "Price",
    organization_id: "OrganizationID",
    category_id: "CategoryID", global_service_id: "GlobalServiceID",
    is_custom: "IsCustom",
  },
  brands: {
    id: "ID", name: "Name",
  },
  models: {
    id: "ID", brand_id: "BrandID", name: "Name",
  },
  welcome_screens: {
    id: "ID", title: "Title", text: "Text",
  },
  game_records: {
    id: "ID", user_id: "UserID", username: "Username", game_id: "GameID",
    start_time: "StartTime", play_time: "PlayTime", score: "Score",
  },
  organizations: {
    id: "ID", name: "Name", subscription_ends_at: "SubscriptionEndsAt", max_users: "MaxUsers",
  },
  subscription_logs: {
    id: "ID", organization_id: "OrganizationID", start_date: "StartDate", end_date: "EndDate",
    max_users: "MaxUsers", amount: "Amount", created_at: "CreatedAt",
  },
  support_tickets: {
    id: "ID", user_id: "UserID", organization_id: "OrganizationID", category: "Category",
    description: "Description", status: "Status", created_at: "CreatedAt",
  },
  service_categories: {
    id: "ID", name: "Name",
  },
  global_services: {
    id: "ID", category_id: "CategoryID", name: "Name", default_price: "DefaultPrice",
  },
  organization_brands: {
    organization_id: "OrganizationID", brand_id: "BrandID",
  },
  organization_models: {
    organization_id: "OrganizationID", model_id: "ModelID",
  },
};

// Reverse maps: App key → DB key
const REVERSE_MAPS = {};
for (const [table, map] of Object.entries(FIELD_MAPS)) {
  REVERSE_MAPS[table] = {};
  for (const [dbKey, appKey] of Object.entries(map)) {
    REVERSE_MAPS[table][appKey] = dbKey;
  }
}

// Sheet name → DB table name
const TABLE_MAP = {
  Users: "users",
  Records: "records",
  Services: "services",
  Brands: "brands",
  Models: "models",
  WelcomeScreens: "welcome_screens",
  GameRecords: "game_records",
  Organizations: "organizations",
  SubscriptionLogs: "subscription_logs",
  SupportTickets: "support_tickets",
  ServiceCategories: "service_categories",
  GlobalServices: "global_services",
  OrganizationBrands: "organization_brands",
  OrganizationModels: "organization_models",
};

// Store key → DB table name
const STORE_KEY_MAP = {
  users: "users",
  records: "records",
  services: "services",
  brands: "brands",
  models: "models",
  welcomescreens: "welcome_screens",
  gamerecords: "game_records",
  organizations: "organizations",
  subscriptionlogs: "subscription_logs",
  supporttickets: "support_tickets",
  servicecategories: "service_categories",
  globalservices: "global_services",
  organizationbrands: "organization_brands",
  organizationmodels: "organization_models",
};

/**
 * Convert DB row (snake_case) → App object (PascalCase / Russian keys)
 */
export function toApp(table, dbRow) {
  if (!dbRow) return null;
  const map = FIELD_MAPS[table];
  if (!map) return dbRow;
  const result = {};
  for (const [key, value] of Object.entries(dbRow)) {
    const appKey = map[key] || key;
    result[appKey] = value;
  }
  return result;
}

/**
 * Convert App object → DB row (snake_case)
 */
export function toDb(table, appObj) {
  if (!appObj) return null;
  const revMap = REVERSE_MAPS[table];
  if (!revMap) return appObj;
  const result = {};
  for (const [key, value] of Object.entries(appObj)) {
    if (key.startsWith("_")) continue; // skip internal fields
    const dbKey = revMap[key] || key;
    if (FIELD_MAPS[table][dbKey] !== undefined || Object.values(FIELD_MAPS[table]).includes(key)) {
      // Cleared form fields come as "", which uuid/timestamp columns reject
      result[dbKey] = value === "" && /_(id|time|at|date)$/.test(dbKey) ? null : value;
    }
  }
  return result;
}

function resolveTable(sheetName) {
  return TABLE_MAP[sheetName] || STORE_KEY_MAP[sheetName] || sheetName;
}

/**
 * Network, gateway, connection and expired-token errors may pass on retry.
 * Anything else with a database code (RLS, constraints, bad data) will fail every time.
 */
function isRetryableError(error) {
  const code = String(error.code || "");
  if (!code) return true;
  return /^(08|53|57)/.test(code) || /^(40001|40P01|PGRST00[0-3]|PGRST30[0-3])$/.test(code);
}

function handleError(error) {
  if (error) {
    console.error("Supabase Error:", error);
    const err = new Error(error.message || "Ошибка базы данных");
    err.code = error.code;
    err.retryable = isRetryableError(error);
    throw err;
  }
}

const UNIQUE_VIOLATION = "23505";

/**
 * A retried insert may hit rows saved by the previous attempt whose response was lost.
 * Returns those rows if all of them are already stored, otherwise null.
 */
async function findAlreadySaved(table, error, dbObjects) {
  if (error?.code !== UNIQUE_VIOLATION) return null;
  const ids = dbObjects.map((o) => o.id).filter(Boolean);
  if (ids.length !== dbObjects.length) return null;
  const { data, error: readError } = await supabase.from(table).select("*").in("id", ids);
  handleError(readError);
  return data.length === ids.length ? data : null;
}

function requireUpdatedRow(data) {
  // RLS hides forbidden rows, so a rejected update returns an empty list without an error
  if (!data || data.length === 0) {
    throw new Error("Запись не найдена или недостаточно прав для изменения");
  }
  return data[0];
}

function isValidUUID(str) {
  if (!str || typeof str !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str.trim());
}

// ========================
// AUTH & REGISTRATION
// ========================

export async function loginUser(username, password) {
  if (!username || !password) throw new Error("Укажите логин и пароль");
  const cleanUsername = username.trim().toLowerCase();
  const email = `${cleanUsername}@asm.kg`;
  
  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email,
    password
  });
  if (authError || !authData.user) {
    throw new Error("Неверный логин или пароль");
  }
  
  // Fetch user profile from public.users
  const { data: profile, error: profileError } = await supabase
    .from("users")
    .select("*")
    .eq("id", authData.user.id)
    .maybeSingle();
    
  if (profileError || !profile) {
    await supabase.auth.signOut();
    throw new Error("Профиль пользователя не найден в системе");
  }
  
  const user = toApp("users", profile);
  if (user.Status !== "Approved" && user.Role !== "Superadmin") {
    await supabase.auth.signOut();
    throw new Error("Ваша учетная запись ожидает проверки Старшим мастером / Администратором");
  }

  // Update last login time
  await supabase
    .from("users")
    .update({ last_login_at: new Date().toISOString() })
    .eq("id", user.ID);

  return user;
}

export async function adminUpdateUserPassword(targetUserId, newPassword) {
  const { error } = await supabase.rpc("admin_update_user_password", {
    target_user_id: targetUserId,
    new_password: newPassword
  });
  handleError(error);
  return { success: true };
}

export async function deleteUser(userId) {
  if (!userId) throw new Error("Укажите пользователя для удаления");
  const { error } = await supabase.rpc("admin_delete_user", {
    target_user_id: userId
  });
  if (error) {
    console.warn("RPC admin_delete_user failed, fallback to direct delete:", error);
    const { error: directErr } = await supabase.from("users").delete().eq("id", userId);
    handleError(directErr || error);
  }
  return { id: userId };
}

export async function logPageView(pageName, userId, orgId) {
  if (!userId) return;
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return; // Skip if session is not yet loaded or authenticated
  
  const { error } = await supabase.from("page_views").insert({
    user_id: userId,
    organization_id: orgId || null,
    page_name: pageName
  });
  if (error) {
    console.warn("Failed to log page view:", error);
  }
}

export async function getOrganizations() {
  const { data, error } = await supabase
    .from("organizations")
    .select("id, name")
    .order("name", { ascending: true });
  handleError(error);
  return data || [];
}

export async function registerUserWithOrg(username, password, orgMode, orgValue) {
  if (!username || !password) throw new Error("Укажите логин и пароль");
  const cleanUsername = username.trim().toLowerCase();
  if (!/^[a-z0-9_.-]+$/i.test(cleanUsername)) {
    throw new Error("Логин может содержать только латинские буквы, цифры, точку, дефис и подчеркивание");
  }
  if (!orgValue) {
    throw new Error(orgMode === "create" ? "Укажите название организации" : "Выберите организацию");
  }

  // Check for existing user
  const { data: existing } = await supabase
    .from("users")
    .select("id")
    .eq("username", cleanUsername)
    .maybeSingle();
  if (existing) throw new Error("Пользователь с таким логином уже существует");

  if (orgMode === "create") {
    // Friendly check; the unique constraint is enforced by the database
    const { data: existingOrg } = await supabase
      .from("organizations")
      .select("id")
      .eq("name", orgValue.trim())
      .maybeSingle();
    if (existingOrg) throw new Error("Организация с таким названием уже существует");
  }

  // The signup trigger assigns role and status itself and creates the new organization
  const orgData = orgMode === "create"
    ? { organization_name: orgValue.trim() }
    : { organization_id: orgValue };
  const email = `${cleanUsername}@asm.kg`;

  const { error: signUpErr } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        ...orgData,
        username: cleanUsername,
        name: "",
        phone: "",
      }
    }
  });
  handleError(signUpErr);

  return {
    success: true,
    message: orgMode === "create" 
      ? "Организация создана. Вы зарегистрированы как Главный мастер." 
      : "Заявка отправлена. Ожидайте подтверждения Главным мастером организации."
  };
}

export async function approveUser(userId, data) {
  if (!data) return getTable("Users");
  
  // Fetch current user details to have full context for updating claims
  const { data: profile, error: profileErr } = await supabase
    .from("users")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  handleError(profileErr);

  if (!profile) throw new Error("Пользователь не найден");
  
  const appProfile = toApp("users", profile);
  
  const role = data.Role || appProfile.Role;
  const status = data.Status || appProfile.Status;
  const orgId = data.OrganizationID || appProfile.OrganizationID;
  const name = data.Name !== undefined ? data.Name : (appProfile.Name || "");
  const phone = data.Phone !== undefined ? data.Phone : (appProfile.Phone || "");

  const { error: rpcErr } = await supabase.rpc("update_user_claims", {
    target_user_id: userId,
    new_role: role,
    new_status: status,
    new_org_id: orgId,
    new_name: name,
    new_phone: phone
  });
  handleError(rpcErr);
  
  return getTable("Users");
}

export async function getUsernames() {
  const { data, error } = await supabase
    .from("users")
    .select("id, username, role, status, name, phone, organization_id");
  handleError(error);
  return (data || []).map((u) => toApp("users", u));
}

export async function updateUserProfile(userId, newPassword, newName, newPhone) {
  if (!userId) throw new Error("Укажите пользователя");

  // Update password in Supabase Auth if provided
  if (newPassword) {
    const { error: authErr } = await supabase.auth.updateUser({
      password: newPassword
    });
    handleError(authErr);
  }

  // Update name and phone in public.users
  const { error: dbErr } = await supabase
    .from("users")
    .update({
      name: newName,
      phone: newPhone
    })
    .eq("id", userId);
  handleError(dbErr);

  // Update auth.users metadata to match
  const { error: metaErr } = await supabase.auth.updateUser({
    data: {
      name: newName,
      phone: newPhone
    }
  });
  handleError(metaErr);

  return { success: true };
}

// ========================
// DATA LOADING
// ========================

export async function getInitData(role, userId, orgId) {
  const isSuper = role === "Superadmin";

  const recordsQuery = supabase.from("records").select("*").order("start_time", { ascending: false });
  const servicesQuery = supabase.from("services").select("*").order("name", { ascending: true });
  const usersQuery = supabase.from("users").select("id, username, role, status, name, phone, organization_id, created_at, last_login_at");
  const brandsQuery = supabase.from("brands").select("*").order("name", { ascending: true });
  const modelsQuery = supabase.from("models").select("*").order("name", { ascending: true });
  const welcomescreensQuery = supabase.from("welcome_screens").select("*");
  const gamerecordsQuery = supabase.from("game_records").select("*");
  const orgsQuery = supabase.from("organizations").select("*").order("name", { ascending: true });
  const serviceCategoriesQuery = supabase.from("service_categories").select("*").order("name", { ascending: true });
  const globalServicesQuery = supabase.from("global_services").select("*").order("name", { ascending: true });
  const orgBrandsQuery = supabase.from("organization_brands").select("*");
  const orgModelsQuery = supabase.from("organization_models").select("*");
  const subscriptionLogsQuery = supabase.from("subscription_logs").select("*").order("created_at", { ascending: false });
  const supportTicketsQuery = supabase.from("support_tickets").select("*").order("created_at", { ascending: false });

  if (!isSuper && orgId && isValidUUID(orgId)) {
    recordsQuery.eq("organization_id", orgId);
    servicesQuery.eq("organization_id", orgId);
    usersQuery.eq("organization_id", orgId);
    orgBrandsQuery.eq("organization_id", orgId);
    orgModelsQuery.eq("organization_id", orgId);
    subscriptionLogsQuery.eq("organization_id", orgId);
  }

  if (!isSuper && userId && isValidUUID(userId)) {
    supportTicketsQuery.eq("user_id", userId);
  }

  const [
    { data: records, error: errRecords },
    { data: services, error: errServices },
    { data: users, error: errUsers },
    { data: brands, error: errBrands },
    { data: models, error: errModels },
    { data: welcomescreens, error: errWS },
    { data: gamerecords, error: errGR },
    { data: orgs, error: errOrgs },
    { data: serviceCategories, error: errSC },
    { data: globalServices, error: errGS },
    { data: orgBrands, error: errOB },
    { data: orgModels, error: errOM },
    { data: subscriptionLogs, error: errSubLogs },
    { data: supportTickets, error: errSubTickets },
  ] = await Promise.all([
    recordsQuery,
    servicesQuery,
    usersQuery,
    brandsQuery,
    modelsQuery,
    welcomescreensQuery,
    gamerecordsQuery,
    orgsQuery,
    serviceCategoriesQuery,
    globalServicesQuery,
    orgBrandsQuery,
    orgModelsQuery,
    subscriptionLogsQuery,
    supportTicketsQuery,
  ]);

  if (errRecords) handleError(errRecords);
  if (errServices) handleError(errServices);
  if (errUsers) handleError(errUsers);
  if (errBrands) handleError(errBrands);
  if (errModels) handleError(errModels);
  if (errWS) handleError(errWS);
  if (errGR) handleError(errGR);
  if (errOrgs) handleError(errOrgs);
  if (errSC) handleError(errSC);
  if (errGS) handleError(errGS);
  if (errOB) handleError(errOB);
  if (errOM) handleError(errOM);
  if (errSubLogs) handleError(errSubLogs);
  if (errSubTickets) handleError(errSubTickets);

  const mappedBrands = (brands || []).map((b) => toApp("brands", b));
  const mappedModels = (models || []).map((m) => toApp("models", m));

  let finalBrands = mappedBrands;
  let finalModels = mappedModels;

  if (!isSuper && orgId) {
    const activeBrandIds = (orgBrands || []).map((ob) => ob.brand_id);
    const activeModelIds = (orgModels || []).map((om) => om.model_id);

    finalBrands = mappedBrands.filter((b) => activeBrandIds.includes(b.ID));
    finalModels = mappedModels.filter((m) => activeModelIds.includes(m.ID));
  }

  return {
    records: (records || []).map((r) => toApp("records", r)),
    services: (services || []).map((s) => toApp("services", s)),
    users: (users || []).map((u) => toApp("users", u)),
    brands: finalBrands,
    models: finalModels,
    globalbrands: mappedBrands,
    globalmodels: mappedModels,
    welcomescreens: (welcomescreens || []).map((w) => toApp("welcome_screens", w)),
    gamerecords: (gamerecords || []).map((g) => toApp("game_records", g)),
    organizations: (orgs || []).map((o) => toApp("organizations", o)),
    servicecategories: (serviceCategories || []).map((sc) => toApp("service_categories", sc)),
    globalservices: (globalServices || []).map((gs) => toApp("global_services", gs)),
    organizationbrands: (orgBrands || []).map((ob) => toApp("organization_brands", ob)),
    organizationmodels: (orgModels || []).map((om) => toApp("organization_models", om)),
    subscriptionlogs: (subscriptionLogs || []).map((sl) => toApp("subscription_logs", sl)),
    supporttickets: (supportTickets || []).map((st) => toApp("support_tickets", st)),
  };
}

export async function getTable(sheetName) {
  const table = resolveTable(sheetName);
  const { data, error } = await supabase.from(table).select("*");
  handleError(error);
  return (data || []).map((row) => toApp(table, row));
}

// ========================
// CRUD
// ========================

export async function addRow(sheetName, obj) {
  const table = resolveTable(sheetName);
  const dbObj = toDb(table, obj);

  if (dbObj.id && !isValidUUID(dbObj.id)) {
    delete dbObj.id;
  } else if (!dbObj.id) {
    delete dbObj.id;
  }

  if (table === "records") {
    if (!dbObj.start_time) dbObj.start_time = new Date().toISOString();
    if (dbObj.status === "Выполнен") {
      if (!dbObj.end_time) dbObj.end_time = new Date().toISOString();
    } else {
      dbObj.end_time = null;
    }
    if (typeof dbObj.services_json === "string") {
      try { dbObj.services_json = JSON.parse(dbObj.services_json); } catch { dbObj.services_json = []; }
    }
  }

  const { data, error } = await supabase.from(table).insert(dbObj).select();
  const saved = await findAlreadySaved(table, error, [dbObj]);
  if (saved) return toApp(table, saved[0]);
  handleError(error);

  return toApp(table, data[0]);
}

export async function addRows(sheetName, objects) {
  if (!objects || !Array.isArray(objects) || objects.length === 0) {
    return [];
  }
  const table = resolveTable(sheetName);
  const dbObjects = objects.map((obj) => {
    const dbObj = toDb(table, obj);
    if (dbObj.id && !isValidUUID(dbObj.id)) {
      delete dbObj.id;
    } else if (!dbObj.id) {
      delete dbObj.id;
    }
    if (table === "records") {
      if (!dbObj.start_time) dbObj.start_time = new Date().toISOString();
      dbObj.end_time = null;
      if (typeof dbObj.services_json === "string") {
        try { dbObj.services_json = JSON.parse(dbObj.services_json); } catch { dbObj.services_json = []; }
      }
    }
    return dbObj;
  });

  if (table === "organization_brands" || table === "organization_models") {
    // The pair itself is the key: an existing one is already what the user asked for
    const { error } = await supabase.from(table).upsert(dbObjects, { ignoreDuplicates: true });
    handleError(error);
    return dbObjects.map((row) => toApp(table, row));
  }

  const { data, error } = await supabase.from(table).insert(dbObjects).select();
  const saved = await findAlreadySaved(table, error, dbObjects);
  if (saved) return saved.map((row) => toApp(table, row));
  handleError(error);

  return (data || []).map((row) => toApp(table, row));
}

export async function updateRecord(obj) {
  const dbObj = toDb("records", obj);
  const id = dbObj.id;
  delete dbObj.id;

  if (dbObj.status === "Выполнен") {
    if (!dbObj.end_time) dbObj.end_time = new Date().toISOString();
  } else {
    dbObj.end_time = null;
  }

  if (typeof dbObj.services_json === "string") {
    try { dbObj.services_json = JSON.parse(dbObj.services_json); } catch { dbObj.services_json = []; }
  }

  const { data, error } = await supabase.from("records").update(dbObj).eq("id", id).select();
  handleError(error);
  return toApp("records", requireUpdatedRow(data));
}

export async function updateRow(sheetName, obj) {
  const table = resolveTable(sheetName);
  const dbObj = toDb(table, obj);
  const id = dbObj.id;
  delete dbObj.id;

  const { data, error } = await supabase.from(table).update(dbObj).eq("id", id).select();
  handleError(error);
  return toApp(table, requireUpdatedRow(data));
}

export async function deleteRow(sheetName, id) {
  const table = resolveTable(sheetName);
  if (table === "users") {
    const userId = typeof id === "object" && id !== null ? (id.ID || id.id) : id;
    return deleteUser(userId);
  }
  let query = supabase.from(table).delete();
  if (typeof id === "object" && id !== null) {
    for (const [key, val] of Object.entries(id)) {
      if ((key === "ID" || key === "id") && (table === "organization_brands" || table === "organization_models")) {
        continue;
      }
      const dbKey = REVERSE_MAPS[table] && REVERSE_MAPS[table][key] ? REVERSE_MAPS[table][key] : key;
      query = query.eq(dbKey, val);
    }
  } else {
    query = query.eq("id", id);
  }
  const { error } = await query;
  handleError(error);

  if (typeof id !== "object") {
    // A delete forbidden by RLS reports success, so make sure the row is gone
    const { data: left, error: checkError } = await supabase.from(table).select("id").eq("id", id);
    handleError(checkError);
    if (left.length > 0) throw new Error("Недостаточно прав для удаления");
  }
  return { id };
}

export async function bulkImport(data) {
  const role = data._role || "Master";
  const userId = data._userId || "";
  const orgId = data.OrganizationID || "";

  // 1. Brands
  if (data.brands && data.brands.length > 0) {
    const { data: existingBrands } = await supabase.from("brands").select("id, name");
    const existingNames = new Set((existingBrands || []).map((b) => b.name.toLowerCase()));
    const newBrands = data.brands
      .filter((b) => b.Name && !existingNames.has(b.Name.trim().toLowerCase()))
      .map((b) => ({ name: b.Name.trim() }));
    if (newBrands.length > 0) {
      await supabase.from("brands").insert(newBrands);
    }
  }

  // 2. Models
  if (data.models && data.models.length > 0) {
    const { data: allBrands } = await supabase.from("brands").select("id, name");
    const { data: existingModels } = await supabase.from("models").select("id, brand_id, name");
    const brandMap = {};
    (allBrands || []).forEach((b) => { brandMap[b.name.toLowerCase()] = b.id; });

    const newModels = [];
    for (const m of data.models) {
      const name = (m.Name || "").trim();
      if (!name) continue;
      let brandId = m.BrandID;
      if (m.BrandName) {
        brandId = brandMap[m.BrandName.trim().toLowerCase()] || brandId;
      }
      if (!brandId || !isValidUUID(brandId)) continue;
      const exists = (existingModels || []).some(
        (em) => String(em.brand_id) === String(brandId) && em.name.toLowerCase() === name.toLowerCase()
      );
      if (!exists) newModels.push({ brand_id: brandId, name });
    }
    if (newModels.length > 0) {
      await supabase.from("models").insert(newModels);
    }
  }

  // 3. Services
  if (data.services && data.services.length > 0) {
    const { data: existingServices } = await supabase.from("services").select("id, name").eq("organization_id", orgId);
    const existingNames = new Set((existingServices || []).map((s) => s.name.toLowerCase()));
    const newServices = data.services
      .filter((s) => s.Name && !existingNames.has(s.Name.trim().toLowerCase()))
      .map((s) => ({ name: s.Name.trim(), price: s.Price || 0, organization_id: orgId }));
    if (newServices.length > 0) {
      await supabase.from("services").insert(newServices);
    }
  }

  return getInitData(role, userId, orgId);
}

export async function bulkUpsertReferences(data, passedRole = null, passedUserId = null, passedOrgId = null) {
  const role = passedRole || data._role || "Superadmin";
  const userId = passedUserId || data._userId || null;
  const orgId = passedOrgId || data.OrganizationID || data.organization_id || null;

  const stats = {
    brands: { created: 0, updated: 0 },
    models: { created: 0, updated: 0 },
    categories: { created: 0, updated: 0 },
    services: { created: 0, updated: 0 },
    errors: 0,
  };

  // 1. Process Categories
  const categoryMap = {}; // name.toLowerCase() -> id
  {
    const { data: existingCats } = await supabase.from("service_categories").select("id, name");
    (existingCats || []).forEach((c) => {
      if (c.name) categoryMap[c.name.trim().toLowerCase()] = c.id;
    });

    if (data.categories && Array.isArray(data.categories) && data.categories.length > 0) {
      for (const cat of data.categories) {
        const name = String(cat.Name || "").trim();
        if (!name) {
          stats.errors++;
          continue;
        }
        const key = name.toLowerCase();
        if (categoryMap[key]) {
          await supabase.from("service_categories").update({ name }).eq("id", categoryMap[key]);
          stats.categories.updated++;
        } else {
          const { data: inserted, error } = await supabase
            .from("service_categories")
            .insert({ name })
            .select("id, name")
            .single();
          if (!error && inserted) {
            categoryMap[key] = inserted.id;
            stats.categories.created++;
          } else {
            stats.errors++;
          }
        }
      }
    }
  }

  // 2. Process Brands
  const brandMap = {}; // name.toLowerCase() -> id
  {
    const { data: existingBrands } = await supabase.from("brands").select("id, name");
    (existingBrands || []).forEach((b) => {
      if (b.name) brandMap[b.name.trim().toLowerCase()] = b.id;
    });

    if (data.brands && Array.isArray(data.brands) && data.brands.length > 0) {
      for (const b of data.brands) {
        const name = String(b.Name || "").trim();
        if (!name) {
          stats.errors++;
          continue;
        }
        const key = name.toLowerCase();
        if (brandMap[key]) {
          await supabase.from("brands").update({ name }).eq("id", brandMap[key]);
          stats.brands.updated++;
        } else {
          const { data: inserted, error } = await supabase
            .from("brands")
            .insert({ name })
            .select("id, name")
            .single();
          if (!error && inserted) {
            brandMap[key] = inserted.id;
            stats.brands.created++;
          } else {
            stats.errors++;
          }
        }
      }
    }
  }

  // 3. Process Models
  if (data.models && Array.isArray(data.models) && data.models.length > 0) {
    const { data: existingModels } = await supabase.from("models").select("id, brand_id, name");
    
    for (const m of data.models) {
      const name = String(m.Name || "").trim();
      const brandName = String(m.BrandName || "").trim();
      if (!name) {
        stats.errors++;
        continue;
      }

      let brandId = m.BrandID;
      if (!brandId && brandName) {
        const bKey = brandName.toLowerCase();
        brandId = brandMap[bKey];
        if (!brandId) {
          const { data: newB, error: bErr } = await supabase
            .from("brands")
            .insert({ name: brandName })
            .select("id, name")
            .single();
          if (!bErr && newB) {
            brandId = newB.id;
            brandMap[bKey] = brandId;
            stats.brands.created++;
          }
        }
      }

      if (!brandId || !isValidUUID(brandId)) {
        stats.errors++;
        continue;
      }

      const existing = (existingModels || []).find(
        (em) => String(em.brand_id) === String(brandId) && em.name.trim().toLowerCase() === name.toLowerCase()
      );

      if (existing) {
        await supabase.from("models").update({ name }).eq("id", existing.id);
        stats.models.updated++;
      } else {
        const { data: ins, error: mErr } = await supabase
          .from("models")
          .insert({ brand_id: brandId, name })
          .select("id, brand_id, name")
          .single();
        if (!mErr && ins) {
          (existingModels || []).push(ins);
          stats.models.created++;
        } else {
          stats.errors++;
        }
      }
    }
  }

  // 4. Process Services
  if (data.services && Array.isArray(data.services) && data.services.length > 0) {
    const isGlobal = role === "Superadmin" || !orgId;

    if (isGlobal) {
      const { data: existingGlobal } = await supabase.from("global_services").select("id, category_id, name, default_price");

      for (const s of data.services) {
        const name = String(s.Name || "").trim();
        const catName = String(s.CategoryName || "").trim();
        const price = Number(s.Price != null ? s.Price : s.DefaultPrice) || 0;
        if (!name) {
          stats.errors++;
          continue;
        }

        let catId = s.CategoryID;
        if (!catId && catName) {
          const cKey = catName.toLowerCase();
          catId = categoryMap[cKey];
          if (!catId) {
            const { data: newCat, error: cErr } = await supabase
              .from("service_categories")
              .insert({ name: catName })
              .select("id, name")
              .single();
            if (!cErr && newCat) {
              catId = newCat.id;
              categoryMap[cKey] = catId;
              stats.categories.created++;
            }
          }
        }

        const existing = (existingGlobal || []).find((eg) => {
          const nameMatch = eg.name.trim().toLowerCase() === name.toLowerCase();
          if (catId) return nameMatch && String(eg.category_id) === String(catId);
          return nameMatch;
        });

        if (existing) {
          await supabase
            .from("global_services")
            .update({ name, default_price: price, ...(catId ? { category_id: catId } : {}) })
            .eq("id", existing.id);
          stats.services.updated++;
        } else {
          const { data: ins, error: sErr } = await supabase
            .from("global_services")
            .insert({ name, default_price: price, category_id: catId || null })
            .select("id, name")
            .single();
          if (!sErr && ins) {
            stats.services.created++;
          } else {
            stats.errors++;
          }
        }
      }
    } else {
      const { data: existingServices } = await supabase
        .from("services")
        .select("id, name, price, category_id")
        .eq("organization_id", orgId);

      for (const s of data.services) {
        const name = String(s.Name || "").trim();
        const catName = String(s.CategoryName || "").trim();
        const price = Number(s.Price != null ? s.Price : 0);
        if (!name) {
          stats.errors++;
          continue;
        }

        let catId = s.CategoryID;
        if (!catId && catName) {
          catId = categoryMap[catName.toLowerCase()] || null;
        }

        const existing = (existingServices || []).find(
          (es) => es.name.trim().toLowerCase() === name.toLowerCase()
        );

        if (existing) {
          await supabase
            .from("services")
            .update({ name, price, ...(catId ? { category_id: catId } : {}) })
            .eq("id", existing.id);
          stats.services.updated++;
        } else {
          const { data: ins, error: sErr } = await supabase
            .from("services")
            .insert({ organization_id: orgId, category_id: catId || null, name, price })
            .select("id, name")
            .single();
          if (!sErr && ins) {
            stats.services.created++;
          } else {
            stats.errors++;
          }
        }
      }
    }
  }

  const totalCreated = stats.brands.created + stats.models.created + stats.categories.created + stats.services.created;
  const totalUpdated = stats.brands.updated + stats.models.updated + stats.categories.updated + stats.services.updated;

  const initData = await getInitData(role, userId, orgId);

  return {
    success: true,
    created: totalCreated,
    updated: totalUpdated,
    errors: stats.errors,
    details: stats,
    initData,
  };
}
