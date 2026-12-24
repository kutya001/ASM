import { defineStore } from "pinia";
import router from "../router";
import { 
  supabase, 
  toApp,
  loginUser, 
  registerUserWithOrg, 
  approveUser, 
  getInitData, 
  getTable, 
  addRow, 
  addRows, 
  updateRecord, 
  updateRow, 
  deleteRow, 
  bulkImport,
  bulkUpsertReferences
} from "../services/api";
import { generateUUID } from "../utils/helpers";


// Unsaved changes survive a page reload: they are kept per user until the server accepts or rejects them
const RETRY_BASE_MS = 4000;
const RETRY_MAX_MS = 60000;
const queueStorageKey = (userId) => `asm_sync_queue_${userId}`;

function readStoredQueue(userId) {
  try {
    const tasks = JSON.parse(localStorage.getItem(queueStorageKey(userId)) || "[]");
    return Array.isArray(tasks) ? tasks : [];
  } catch (e) {
    return [];
  }
}

function writeStoredQueue(userId, tasks) {
  try {
    if (tasks.length > 0) localStorage.setItem(queueStorageKey(userId), JSON.stringify(tasks));
    else localStorage.removeItem(queueStorageKey(userId));
  } catch (e) {
    console.warn("Не удалось сохранить очередь изменений:", e);
  }
}

export const useMainStore = defineStore("main", {
  state: () => {
    let savedUser = null;
    try {
      const val = localStorage.getItem("currentUser");
      if (val) savedUser = JSON.parse(val);
    } catch (e) {
      localStorage.removeItem("currentUser");
    }
    return {
      user: savedUser,
      db: { 
        records: [], 
        services: [], 
        brands: [], 
        models: [], 
        users: [], 
        welcomescreens: [], 
        gamerecords: [], 
        organizations: [],
        servicecategories: [],
        globalservices: [],
        organizationbrands: [],
        organizationmodels: [],
        globalbrands: [],
        globalmodels: [],
        subscriptionlogs: [],
        supporttickets: []
      },
      syncQueue: [],
      isSyncing: false,
      toasts: [],
      loading: false,
      initError: null,
      syncStatus: "synced",
      logoUrl: localStorage.getItem("app_logo_url") || "",
      welcomeBannerUrl: localStorage.getItem("app_welcome_banner_url") || "",
      appIcon: localStorage.getItem("app_icon_class") || "bi-car-front-fill",
      showGamesLobby: false,
      activeGameId: null,
      currentGameSessionId: null,
      activeGameSeconds: 0,
      activeGameScore: 0,
      gameTimerInterval: null,
      _realtimeChannel: null,
      _runningQueue: null,
    };
  },
  getters: {
    mastersList() {
      return this.db.users.filter((u) => u.Role !== "Superadmin");
    },
    currentUserMasterID() {
      return this.user ? this.user.ID : null;
    },
    sortedBrands() {
      let b = this.db.brands || [];
      if (b.length === 0 && this.db.globalbrands && this.db.globalbrands.length > 0) {
        b = this.db.globalbrands;
      }
      const uniqueNames = new Set();
      const bUnique = b.filter(item => {
          const name = String(item.Name || "").toLowerCase().trim();
          if(uniqueNames.has(name)) return false;
          uniqueNames.add(name);
          return true;
      });
      return bUnique.sort((x, y) =>
        String(x.Name || "")
          .toLowerCase()
          .localeCompare(String(y.Name || "").toLowerCase()),
      );
    },
    sortedServices() {
      let s = this.db.services || [];
      const uniqueNames = new Set();
      const sUnique = s.filter(item => {
          const name = String(item.Name || "").toLowerCase().trim();
          if(uniqueNames.has(name)) return false;
          uniqueNames.add(name);
          return true;
      });
      return sUnique.sort((x, y) =>
        String(x.Name || "")
          .toLowerCase()
          .localeCompare(String(y.Name || "").toLowerCase()),
      );
    },
  },
  actions: {
    async initAuth() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || !session.user) {
          this.user = null;
          localStorage.removeItem("currentUser");
          return null;
        }
        const { data: profile, error } = await supabase
          .from("users")
          .select("*")
          .eq("id", session.user.id)
          .maybeSingle();
        if (error || !profile || (profile.status !== "Approved" && profile.role !== "Superadmin")) {
          await this.logout();
          return null;
        }
        const appUser = toApp("users", profile);
        this.user = appUser;
        localStorage.setItem("currentUser", JSON.stringify(appUser));

        // Access rules compare JWT claims with the profile: get a fresh token if rights have changed
        const claims = session.user.app_metadata || {};
        if (claims.role !== profile.role || (claims.organization_id || null) !== (profile.organization_id || null)) {
          await supabase.auth.refreshSession();
        }
        return appUser;
      } catch (err) {
        console.warn("Session check failed:", err);
        return this.user;
      }
    },
    async login(username, password) {
      let res = await loginUser(username, password);
      this.user = res;
      localStorage.setItem("currentUser", JSON.stringify(res));
      this.showToast(`Успешный вход. Привет, ${res.Name || res.Username}!`);
      await this.loadInitialData();
      const role = res.Role || res.role;
      if (role === "Superadmin") {
        router.push("/all_users");
      } else {
        router.push("/records");
      }
    },
    async register(username, password, orgMode, orgValue) {
      let res = await registerUserWithOrg(username, password, orgMode, orgValue);
      this.showToast(res.message);
    },
    showToast(msg, type = "success") {
      const id = Date.now();
      let shortMsg = msg;
      if (type === 'success' && typeof msg === 'string') {
        const lower = msg.toLowerCase();
        if (lower.includes('сохранен') || lower.includes('сохранить') || lower.includes('сохранено') || lower.includes('сохранена')) {
          shortMsg = 'Сохранено';
        } else if (lower.includes('успешно') || lower.includes('обновлен') || lower.includes('обновлено') || lower.includes('добавлен') || lower.includes('добавлена') || lower.includes('создан') || lower.includes('создана') || lower.includes('импортирован') || lower.includes('выполнен')) {
          shortMsg = 'Выполнено';
        }
      }
      this.toasts.push({ id, msg: shortMsg, type });
      setTimeout(() => {
        this.toasts = this.toasts.filter((t) => t.id !== id);
      }, 3000);
    },
    updateBranding(logoUrl, welcomeBannerUrl, appIcon) {
      this.logoUrl = logoUrl || "";
      this.welcomeBannerUrl = welcomeBannerUrl || "";
      this.appIcon = appIcon || "bi-car-front-fill";
      localStorage.setItem("app_logo_url", this.logoUrl);
      localStorage.setItem("app_welcome_banner_url", this.welcomeBannerUrl);
      localStorage.setItem("app_icon_class", this.appIcon);
    },
    toggleGamesLobby(show) {
      this.showGamesLobby = show;
      if (!show) {
        this.setActiveGameId(null);
      }
    },
    setActiveGameId(id) {
      if (this.activeGameId && this.activeGameId !== id) {
        this.stopGameSession();
      }
      this.activeGameId = id;
      if (id) {
        this.startGameSession(id);
      }
    },
    startGameSession(gameId) {
      if (!this.user) return;
      if (this.gameTimerInterval) {
        clearInterval(this.gameTimerInterval);
        this.gameTimerInterval = null;
      }
      const id = generateUUID();
      const newRecord = {
        ID: id,
        UserID: this.user.ID,
        Username: this.user.Username,
        GameID: gameId,
        StartTime: new Date().toISOString(),
        PlayTime: 0,
        Score: 0
      };
      if (!this.db.gamerecords) {
        this.db.gamerecords = [];
      }
      this.db.gamerecords.push(newRecord);
      this.dispatchSync("addRow", newRecord, "GameRecords");
      this.currentGameSessionId = id;
      this.activeGameSeconds = 0;
      this.activeGameScore = 0;
      this.gameTimerInterval = setInterval(() => {
        this.activeGameSeconds++;
        const idx = this.db.gamerecords.findIndex(r => r.ID === id);
        if (idx !== -1) {
          this.db.gamerecords[idx].PlayTime = this.activeGameSeconds;
        }
        if (this.activeGameSeconds % 10 === 0) {
          this.saveSessionToServer();
        }
      }, 1000);
    },
    stopGameSession() {
      if (this.gameTimerInterval) {
        clearInterval(this.gameTimerInterval);
        this.gameTimerInterval = null;
      }
      if (this.currentGameSessionId) {
        this.saveSessionToServer();
        this.currentGameSessionId = null;
      }
    },
    updateSessionScore(score) {
      const numericScore = Number(score) || 0;
      if (numericScore > this.activeGameScore) {
        this.activeGameScore = numericScore;
        if (this.currentGameSessionId) {
          const idx = this.db.gamerecords.findIndex(r => r.ID === this.currentGameSessionId);
          if (idx !== -1) {
            this.db.gamerecords[idx].Score = Math.max(Number(this.db.gamerecords[idx].Score) || 0, numericScore);
          }
        }
      }
    },
    async saveSessionToServer() {
      if (!this.currentGameSessionId) return;
      const id = this.currentGameSessionId;
      const idx = this.db.gamerecords.findIndex(r => r.ID === id);
      if (idx !== -1) {
        const record = this.db.gamerecords[idx];
        const updated = {
          ID: record.ID,
          UserID: record.UserID,
          Username: record.Username,
          GameID: record.GameID,
          StartTime: record.StartTime,
          PlayTime: this.activeGameSeconds,
          Score: this.activeGameScore
        };
        this.dispatchSync("updateRow", updated, "GameRecords");
      }
    },
    async loadWelcomeScreenInfo() {
      try {
        const screens = await getTable("WelcomeScreens");
        if (Array.isArray(screens) && screens.length > 0) {
          this.db.welcomescreens = screens;
          const screen = screens.find((s) => s.ID === "welcome_main") || screens[0];
          if (screen) {
            if (screen.Title) localStorage.setItem("welcome_screen_title", screen.Title);
            if (screen.Text) localStorage.setItem("welcome_screen_text", screen.Text);
          }
        }
      } catch (err) {
        console.error("Failed to load welcome screen info", err);
      }
    },
    async loadInitialData() {
      if (!this.user) return;
      this.loading = true;
      try {
        const role = this.user.Role || this.user.role;
        const id = this.user.ID || this.user.id;
        const orgId = this.user.OrganizationID || this.user.organization_id;
        let d = await getInitData(role, id, orgId);

        // Parse ServicesJSON for records
        d.records.forEach((r) => {
          if (r.ServicesJSON) {
            try {
              r.ServicesJSON =
                typeof r.ServicesJSON === "string"
                  ? JSON.parse(r.ServicesJSON)
                  : r.ServicesJSON;
            } catch (e) {
              r.ServicesJSON = [];
            }
          } else r.ServicesJSON = [];
        });

        if (!d.welcomescreens) {
          d.welcomescreens = [];
        }

        this.db = d;
        this.syncStatus = "synced";

        // Start Realtime subscription instead of polling
        this.startRealtimeSync();
        this.resumeSyncQueue();
      } catch (e) {
        this.initError = e.message;
      } finally {
        this.loading = false;
      }
    },
    async bulkUpsertReferences(payload) {
      if (!this.user) return { success: false, error: "Not authenticated" };
      this.loading = true;
      try {
        const role = this.user.Role || this.user.role;
        const id = this.user.ID || this.user.id;
        const orgId = this.user.OrganizationID || this.user.organization_id;
        const res = await bulkUpsertReferences(payload, role, id, orgId);
        if (res.success && res.initData) {
          const d = res.initData;
          if (d.records) {
            d.records.forEach((r) => {
              if (r.ServicesJSON) {
                try {
                  r.ServicesJSON =
                    typeof r.ServicesJSON === "string"
                      ? JSON.parse(r.ServicesJSON)
                      : r.ServicesJSON;
                } catch (e) {
                  r.ServicesJSON = [];
                }
              } else r.ServicesJSON = [];
            });
          }
          if (!d.welcomescreens) {
            d.welcomescreens = [];
          }
          this.db = d;
        }
        return res;
      } finally {
        this.loading = false;
      }
    },
    async logout() {
      // Cleanup Realtime channel
      if (this._realtimeChannel) {
        supabase.removeChannel(this._realtimeChannel);
        this._realtimeChannel = null;
      }
      try {
        await supabase.auth.signOut();
      } catch (e) {
        console.warn("Auth signout failed silently:", e);
      }
      this.user = null;
      // Unsaved changes stay in localStorage under this user's key and continue after the next login
      this.syncQueue = [];
      this.isSyncing = false;
      this.db = {
        records: [],
        services: [],
        brands: [],
        models: [],
        users: [],
        welcomescreens: [],
        gamerecords: [],
        organizations: [],
        servicecategories: [],
        globalservices: [],
        organizationbrands: [],
        organizationmodels: [],
        globalbrands: [],
        globalmodels: [],
        subscriptionlogs: [],
        supporttickets: []
      };
      this.syncStatus = "synced";
      localStorage.removeItem("currentUser");
    },
    setUsers(users) {
      this.db.users = users;
    },
    updateUserInStore(userData) {
      const idx = this.db.users.findIndex(u => u.ID === userData.ID);
      if (idx !== -1) {
        this.db.users[idx] = { ...this.db.users[idx], ...userData };
      } else {
        this.db.users.push(userData);
      }
    },
    deleteUserInStore(userId) {
      this.db.users = this.db.users.filter(u => u.ID !== userId);
    },
    async dispatchSync(taskName, payload, sheet = null) {
      this.isSyncing = true;
      
      // Inject OrganizationID if missing and relevant, and ensure valid UUID
      // Skip ID injection for junction tables (no own ID column) and array payloads
      const junctionSheets = ['OrganizationBrands', 'OrganizationModels'];
      const isJunction = sheet && junctionSheets.includes(sheet);
      
      if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
        if (!isJunction && taskName !== 'deleteRow') {
          if (!payload.ID || String(payload.ID).startsWith('local_') || String(payload.ID).startsWith('temp_')) {
            payload.ID = generateUUID();
          }
        }
        if (this.user && !isJunction) {
          payload.OrganizationID = payload.OrganizationID || this.user.OrganizationID;
        }
      }

      if (Array.isArray(payload) && !isJunction) {
        payload.forEach((item) => { if (!item.ID) item.ID = generateUUID(); });
      }

      const task = { key: generateUUID(), taskName, payload, sheet };
      this.syncQueue.push(task);
      if (this.user) {
        writeStoredQueue(this.user.ID, [...readStoredQueue(this.user.ID), task]);
      }

      // --- Optimistic UI Updates ---
      try {
        if (taskName === "addRow" && sheet) {
          const key = sheet.toLowerCase();
          if (this.db[key]) {
            const tempItem = { 
              ...payload, 
              ID: payload.ID
            };
            const exists = this.db[key].some(x => x.ID === tempItem.ID);
            if (!exists) {
              if (key === "records") {
                if (tempItem.ServicesJSON) {
                  try {
                    tempItem.ServicesJSON = typeof tempItem.ServicesJSON === "string" ? JSON.parse(tempItem.ServicesJSON) : tempItem.ServicesJSON;
                  } catch (e) {
                    tempItem.ServicesJSON = [];
                  }
                } else {
                  tempItem.ServicesJSON = [];
                }
                this.db.records.unshift(tempItem);
              } else {
                this.db[key].push(tempItem);
              }
            }
          }
        } else if (taskName === "addRows" && sheet) {
          const key = sheet.toLowerCase();
          if (this.db[key] && Array.isArray(payload)) {
            payload.forEach(item => {
              const tempItem = { 
                ...item, 
                ID: item.ID
              };
              this.db[key].push(tempItem);
            });
          }
        } else if (taskName === "updateRecord") {
          const idx = this.db.records.findIndex(r => r.ID === payload.ID);
          if (idx !== -1) {
            const updated = { ...this.db.records[idx], ...payload };
            if (updated.ServicesJSON) {
              try {
                updated.ServicesJSON = typeof updated.ServicesJSON === "string" ? JSON.parse(updated.ServicesJSON) : updated.ServicesJSON;
              } catch (e) {}
            }
            this.db.records[idx] = updated;
          }
        } else if (taskName === "updateRow" && sheet) {
          const key = sheet.toLowerCase();
          if (this.db[key]) {
            const idx = this.db[key].findIndex(r => r.ID === payload.ID);
            if (idx !== -1) {
              this.db[key][idx] = { ...this.db[key][idx], ...payload };
            }
          }
        } else if (taskName === "deleteRow" && sheet) {
          const key = sheet.toLowerCase();
          if (this.db[key]) {
            if (typeof payload === "object" && payload !== null) {
              this.db[key] = this.db[key].filter(r => {
                return !Object.entries(payload).every(([k, v]) => String(r[k]) === String(v));
              });
            } else {
              this.db[key] = this.db[key].filter(r => r.ID !== payload);
            }
          }
        }
      } catch (optErr) {
        console.warn("Optimistic update failed silently:", optErr);
      }
      // --- End of Optimistic UI Updates ---

      this.processSyncQueue();
    },
    resumeSyncQueue() {
      if (!this.user) return;
      if (this.syncQueue.length === 0) {
        this.syncQueue = readStoredQueue(this.user.ID);
      }
      this.processSyncQueue();
    },
    async processSyncQueue() {
      const queue = this.syncQueue;
      if (!this.user || queue.length === 0 || this._runningQueue === queue) return;
      this._runningQueue = queue;
      this.isSyncing = true;

      const ownerId = this.user.ID;
      // Logout replaces the queue, so results of the old one must not touch the new session
      const isCurrent = () => this.syncQueue === queue;
      const finishTask = (task) => {
        queue.shift();
        writeStoredQueue(ownerId, readStoredQueue(ownerId).filter((t) => t.key !== task.key));
      };
      let attempts = 0;
      let hasRejected = false;

      const parseRecordServices = (r) => {
        if (r && r.ServicesJSON) {
          try {
            r.ServicesJSON = typeof r.ServicesJSON === "string" ? JSON.parse(r.ServicesJSON) : r.ServicesJSON;
          } catch (e) {
            r.ServicesJSON = [];
          }
        } else if (r) {
          r.ServicesJSON = [];
        }
      };

      while (isCurrent() && queue.length > 0) {
        let task = queue[0];
        try {
          this.syncStatus = "updating";
          // Without a session the request would go out as anonymous and be rejected for good
          const { data: { session } } = await supabase.auth.getSession();
          if (!isCurrent()) break;
          if (!session) throw Object.assign(new Error("Сессия недоступна"), { retryable: true });
          let newData;
          if (task.taskName === "updateRecord") {
            newData = await updateRecord(task.payload);
            if (!isCurrent()) { finishTask(task); break; }
            if (newData) {
              parseRecordServices(newData);
              const idx = this.db.records.findIndex(r => r.ID === newData.ID);
              if (idx !== -1) {
                this.db.records[idx] = { ...this.db.records[idx], ...newData };
              } else {
                this.db.records.unshift(newData);
              }
            }
          } else if (task.taskName === "approveUser") {
            newData = await approveUser(
              task.payload.id,
              task.payload.data,
            );
            if (!isCurrent()) { finishTask(task); break; }
            if (newData) {
              const idx = this.db.users.findIndex(u => u.ID === newData.ID);
              if (idx !== -1) {
                this.db.users[idx] = { ...this.db.users[idx], ...newData };
              }
            }
          } else if (task.taskName === "addRow") {
            newData = await addRow(task.sheet, task.payload);
            if (!isCurrent()) { finishTask(task); break; }
            const key = task.sheet.toLowerCase();
            if (this.db[key] && newData) {
              if (key === "records") {
                parseRecordServices(newData);
              }
              const idx = this.db[key].findIndex(r => r.ID === task.payload.ID);
              if (idx !== -1) {
                this.db[key][idx] = newData;
              } else {
                if (key === "records") {
                  this.db.records.unshift(newData);
                } else {
                  this.db[key].push(newData);
                }
              }
            }
          } else if (task.taskName === "addRows") {
            newData = await addRows(task.sheet, task.payload);
            if (!isCurrent()) { finishTask(task); break; }
            const key = task.sheet.toLowerCase();
            if (this.db[key] && Array.isArray(newData)) {
              if (key === "records") {
                newData.forEach(parseRecordServices);
              }
              if (key === 'organizationbrands') {
                const pairs = new Set(task.payload.map(p => `${p.OrganizationID}_${p.BrandID}`));
                this.db[key] = this.db[key].filter(r => !pairs.has(`${r.OrganizationID}_${r.BrandID}`));
              } else if (key === 'organizationmodels') {
                const pairs = new Set(task.payload.map(p => `${p.OrganizationID}_${p.ModelID}`));
                this.db[key] = this.db[key].filter(r => !pairs.has(`${r.OrganizationID}_${r.ModelID}`));
              } else {
                const tempIds = new Set(task.payload.map(p => p.ID));
                this.db[key] = this.db[key].filter(r => !tempIds.has(r.ID));
              }
              this.db[key].push(...newData);
            }
          } else if (task.taskName === "bulkImport") {
            newData = await bulkImport(task.payload);
            if (!isCurrent()) { finishTask(task); break; }
            if (newData) {
              this.db = newData;
              if (this.db.records) {
                this.db.records.forEach(parseRecordServices);
              }
            }
          } else if (task.taskName === "updateRow") {
            newData = await updateRow(task.sheet, task.payload);
            if (!isCurrent()) { finishTask(task); break; }
            const key = task.sheet.toLowerCase();
            if (this.db[key] && newData) {
              if (key === "records") {
                parseRecordServices(newData);
              }
              const idx = this.db[key].findIndex(r => r.ID === newData.ID);
              if (idx !== -1) {
                this.db[key][idx] = { ...this.db[key][idx], ...newData };
              }
            }
          } else if (task.taskName === "deleteRow") {
            newData = await deleteRow(task.sheet, task.payload);
            if (!isCurrent()) { finishTask(task); break; }
            const key = task.sheet.toLowerCase();
            if (this.db[key] && newData) {
              // For junction tables (compound key), optimistic update already removed the row.
              // For standard tables, filter by ID.
              if (typeof task.payload === 'object' && task.payload !== null) {
                // Compound key delete — already removed optimistically, no further action needed
              } else {
                this.db[key] = this.db[key].filter(r => r.ID !== newData.id);
              }
            }
          } else {
            throw new Error(`Неизвестная операция: ${task.taskName}`);
          }

          finishTask(task);
          attempts = 0;
          this.syncStatus = "synced";
        } catch (e) {
          console.error("Ошибка синхронизации:", e);
          if (!isCurrent()) {
            if (!e.retryable) finishTask(task);
            break;
          }
          this.syncStatus = "error";

          if (!e.retryable) {
            // The server will never accept this change: drop it so that the rest can be saved
            finishTask(task);
            attempts = 0;
            hasRejected = true;
            this.showToast(`Изменение не сохранено: ${e.message}`, "error");
            continue;
          }

          if (attempts === 0) {
            this.showToast("Нет связи с сервером. Изменения сохранятся, когда она появится.", "error");
          }
          const delay = Math.min(RETRY_BASE_MS * 2 ** attempts, RETRY_MAX_MS);
          attempts++;
          await new Promise((r) => setTimeout(r, delay));
        }
      }

      if (this._runningQueue === queue) this._runningQueue = null;
      if (!isCurrent()) return;
      this.isSyncing = false;
      this.syncStatus = "synced";
      // Rejected changes are still on screen: show what is really stored
      if (hasRejected) await this.loadInitialData();
    },

    // ========================
    // REALTIME (replaces polling)
    // ========================
    startRealtimeSync() {
      if (this._realtimeChannel) {
        supabase.removeChannel(this._realtimeChannel);
        this._realtimeChannel = null;
      }
      const tableToStoreKey = {
        records: "records",
        services: "services",
        users: "users",
        brands: "brands",
        models: "models",
        welcome_screens: "welcomescreens",
        game_records: "gamerecords",
        organizations: "organizations",
        service_categories: "servicecategories",
        global_services: "globalservices",
        organization_brands: "organizationbrands",
        organization_models: "organizationmodels",
        subscription_logs: "subscriptionlogs",
        support_tickets: "supporttickets"
      };

      const FIELD_MAPS = {
        users: { id: "ID", username: "Username", name: "Name", phone: "Phone", role: "Role", status: "Status", organization_id: "OrganizationID", created_at: "CreatedAt", last_login_at: "LastLoginAt" },
        records: { id: "ID", client_name: "ClientName", phone: "Phone", car_number: "CarNumber", brand_id: "BrandID", model_id: "ModelID", master_id: "MasterID", start_time: "StartTime", end_time: "EndTime", status: "Status", services_json: "ServicesJSON", additional_services: "AdditionalServices", total_amount: "TotalAmount", comment: "Comment", is_paid: "IsPaid", organization_id: "OrganizationID" },
        services: { id: "ID", name: "Name", price: "Price", organization_id: "OrganizationID", category_id: "CategoryID", global_service_id: "GlobalServiceID", is_custom: "IsCustom" },
        brands: { id: "ID", name: "Name" },
        models: { id: "ID", brand_id: "BrandID", name: "Name" },
        welcome_screens: { id: "ID", title: "Title", text: "Text" },
        game_records: { id: "ID", user_id: "UserID", username: "Username", game_id: "GameID", start_time: "StartTime", play_time: "PlayTime", score: "Score" },
        organizations: { id: "ID", name: "Name", subscription_ends_at: "SubscriptionEndsAt", max_users: "MaxUsers" },
        subscription_logs: { id: "ID", organization_id: "OrganizationID", start_date: "StartDate", end_date: "EndDate", max_users: "MaxUsers", amount: "Amount", created_at: "CreatedAt" },
        support_tickets: { id: "ID", user_id: "UserID", organization_id: "OrganizationID", category: "Category", description: "Description", status: "Status", created_at: "CreatedAt" },
        service_categories: { id: "ID", name: "Name" },
        global_services: { id: "ID", category_id: "CategoryID", name: "Name", default_price: "DefaultPrice" },
        organization_brands: { organization_id: "OrganizationID", brand_id: "BrandID" },
        organization_models: { organization_id: "OrganizationID", model_id: "ModelID" },
      };

      function mapRow(table, dbRow) {
        if (!dbRow) return null;
        const map = FIELD_MAPS[table];
        if (!map) return dbRow;
        const result = {};
        for (const [key, value] of Object.entries(dbRow)) {
          result[map[key] || key] = value;
        }
        if (table === "organization_brands") {
          result.ID = `${dbRow.organization_id}_${dbRow.brand_id}`;
        }
        if (table === "organization_models") {
          result.ID = `${dbRow.organization_id}_${dbRow.model_id}`;
        }
        if (table === "records" && result.ServicesJSON) {
          if (typeof result.ServicesJSON === "string") {
            try {
              result.ServicesJSON = JSON.parse(result.ServicesJSON);
            } catch (e) {
              result.ServicesJSON = [];
            }
          }
        }
        return result;
      }

      const isSuper = this.user && this.user.Role === 'Superadmin';
      const myOrgId = this.user ? this.user.OrganizationID : null;

      const channel = supabase
        .channel("db-all-changes")
        .on("postgres_changes", { event: "*", schema: "public" }, (payload) => {
          const table = payload.table;
          const storeKey = tableToStoreKey[table];
          if (!storeKey || !this.db[storeKey]) return;

          const eventType = payload.eventType;

          if (eventType === "INSERT") {
            const newRow = mapRow(table, payload.new);
            if (newRow) {
              // Client-side multi-tenancy filter
              if (!isSuper && newRow.OrganizationID && String(newRow.OrganizationID) !== String(myOrgId)) {
                return;
              }
              
              const existing = this.db[storeKey].find(r => r.ID === newRow.ID);
              if (!existing) {
                if (storeKey === "records") {
                  this.db[storeKey].unshift(newRow);
                } else {
                  this.db[storeKey].push(newRow);
                }
              } else {
                const idx = this.db[storeKey].indexOf(existing);
                this.db[storeKey][idx] = { ...existing, ...newRow };
              }
            }
          } else if (eventType === "UPDATE") {
            const updatedRow = mapRow(table, payload.new);
            if (updatedRow) {
              // Client-side multi-tenancy filter
              if (!isSuper && updatedRow.OrganizationID && String(updatedRow.OrganizationID) !== String(myOrgId)) {
                return;
              }

              const idx = this.db[storeKey].findIndex(r => r.ID === updatedRow.ID);
              if (idx !== -1) {
                this.db[storeKey][idx] = { ...this.db[storeKey][idx], ...updatedRow };
              }
            }
          } else if (eventType === "DELETE") {
            const oldRow = mapRow(table, payload.old);
            if (oldRow) {
              if (table === "organization_brands" || table === "organization_models") {
                const targetId = table === "organization_brands" 
                  ? `${oldRow.OrganizationID}_${oldRow.BrandID}` 
                  : `${oldRow.OrganizationID}_${oldRow.ModelID}`;
                this.db[storeKey] = this.db[storeKey].filter(r => r.ID !== targetId);
              } else if (oldRow.ID) {
                this.db[storeKey] = this.db[storeKey].filter(r => r.ID !== oldRow.ID);
              }
            }
          }
        })
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            console.log("Realtime: subscribed to all tables");
          }
        });

      this._realtimeChannel = channel;
    },
  },
});
