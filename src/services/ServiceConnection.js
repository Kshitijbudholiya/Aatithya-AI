import axios from "axios";

const API = "https://host--aatithya-ai--cnkl59gw9v4t.code.run/api/";

const login_url = API + "login";
const refresh_url = API + "token/refresh/";
const profile_url = API + "profile";
const change_password_url = API + "change-password";
const recording_url = API + "calls";
const branches_url = API + "branches";
const room_types_url = API + "room-types";
const dining_tables_url = API + "dining-tables";
const room_reservations_url = API + "room-reservations";
const table_reservations_url = API + "table-reservations";
const live_url = API + "live";
const kb_url = API + "kb";
const agent_url = API + "agent";
const settings_url = API + "settings";
const dashboard_url = API + "dashboard";
const billing_url = API + "billing";
const health_url = API + "health";
const users_url = API + "users";
const roles_url = API + "roles";
const audit_url = API + "audit";
const web_call_url = API.replace(/^http/, "ws").replace(/api\/$/, "web");
const listen_call_url = API.replace(/^http/, "ws").replace(/api\/$/, "listen");

const ACCESS_KEY = "access_token";
const REFRESH_KEY = "refresh_token";
const USER_KEY = "auth_user";

let session_expired_handler = () => { };

const set_session_expired_handler = (handler) => {
  session_expired_handler = handler;
};

const has_session = () => !!sessionStorage.getItem(ACCESS_KEY);

const save_session = (response) => {
  sessionStorage.setItem(ACCESS_KEY, response.access);
  sessionStorage.setItem(REFRESH_KEY, response.refresh);
  sessionStorage.setItem(USER_KEY, JSON.stringify(response.user));
};

const save_session_user = (user) => {
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
};

const get_session_user = () => {
  try {
    const raw = sessionStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const clear_session = () => {
  sessionStorage.removeItem(ACCESS_KEY);
  sessionStorage.removeItem(REFRESH_KEY);
  sessionStorage.removeItem(USER_KEY);
};

const end_session = () => {
  clear_session();
  session_expired_handler();
};

const clean_params = (params) =>
  Object.fromEntries(
    Object.entries(params || {}).filter(
      ([, value]) =>
        value !== undefined && value !== null && value !== "" && value !== "all",
    ),
  );

const is_unauthorized = (error) =>
  axios.isAxiosError(error) && error.response?.status === 401;

const with_refresh = async (url_for, call) => {
  try {
    return await call();
  } catch (error) {
    if (!is_unauthorized(error) || url_for === login_url) throw error;
    try {
      await refresh_access_token();
    } catch {
      end_session();
      throw error;
    }
    try {
      return await call();
    } catch (retry_error) {
      if (is_unauthorized(retry_error)) end_session();
      throw retry_error;
    }
  }
};

// GET REQUEST
const send_get_request = async (url_for, params = {}, config = {}) => {
  try {
    const token = sessionStorage.getItem(ACCESS_KEY);
    const response = await axios.get(url_for, {
      ...config,
      params: clean_params(params),
      headers: {
        ...config.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error("GET API ERROR:", url_for);
      console.error("Status:", error.response?.status);
      console.error("Response data:", error.response?.data);
    } else {
      console.error("Unexpected error:", error);
    }

    throw error;
  }
};

// POST REQUEST
const send_post_request = async (url_for, data = {}, config = {}) => {
  try {
    const token = sessionStorage.getItem(ACCESS_KEY);
    const response = await axios.post(url_for, data, {
      ...config,
      headers: {
        ...config.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error("POST API ERROR:", url_for);
      console.error("Status:", error.response?.status);
      console.error("Response data:", error.response?.data);
    } else {
      console.error("Unexpected error:", error);
    }

    throw error;
  }
};

const server_get_request = (url_for, params = {}, config = {}) =>
  with_refresh(url_for, () => send_get_request(url_for, params, config));

const server_post_request = (url_for, data = {}, config = {}) =>
  with_refresh(url_for, () => send_post_request(url_for, data, config));

const refresh_access_token = async () => {
  const refresh = sessionStorage.getItem(REFRESH_KEY);

  if (!refresh) {
    throw new Error("No refresh token available");
  }

  const response = await axios.post(refresh_url, {
    refresh,
  });

  sessionStorage.setItem(ACCESS_KEY, response.data.access);

  return response.data.access;
};

export {
  login_url,
  profile_url,
  change_password_url,
  recording_url,
  branches_url,
  room_types_url,
  dining_tables_url,
  room_reservations_url,
  table_reservations_url,
  live_url,
  kb_url,
  agent_url,
  settings_url,
  dashboard_url,
  billing_url,
  health_url,
  users_url,
  roles_url,
  audit_url,
  web_call_url,
  listen_call_url,
  server_get_request,
  server_post_request,
  refresh_access_token,
  set_session_expired_handler,
  has_session,
  save_session,
  save_session_user,
  get_session_user,
  clear_session,
};
