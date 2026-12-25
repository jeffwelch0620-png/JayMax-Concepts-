import axios from "axios";
import { authLogin, authLogout, currentSession } from "./api";

jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn(), interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } } } }));
const user = { id: "usr_a", role: "owner" }, token = `${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 }))}.synthetic`;
const answer = mark => ({ data: { user, token, ...(mark ? { knownBrowser: mark } : {}) } });
const post = axios.post;
beforeEach(() => { localStorage.clear(); post.mockReset(); });
afterEach(() => localStorage.clear());
const sent = n => post.mock.calls[n][1].knownBrowsers;

test("a browser sends back the marks of logins it has signed in, newest first, and they outlive signing out", async () => {
  post.mockResolvedValueOnce(answer("mark-a")).mockResolvedValueOnce(answer("mark-b")).mockResolvedValue(answer("mark-a"));
  await authLogin("a@example.invalid", "TEST-ONLY"); expect(sent(0)).toEqual([]);
  expect(currentSession()).toEqual({ user, token });   // the mark is no part of the session
  authLogout();
  await authLogin("b@example.invalid", "TEST-ONLY"); expect(sent(1)).toEqual(["mark-a"]);
  await authLogin("a@example.invalid", "TEST-ONLY"); expect(sent(2)).toEqual(["mark-b", "mark-a"]);
  await authLogin("a@example.invalid", "TEST-ONLY"); expect(sent(3)).toEqual(["mark-a", "mark-b"]);
});

test("damaged marks are left out, and an older server without marks still signs in", async () => {
  localStorage.setItem("jaymax_known_browser", "{not json");
  post.mockResolvedValue(answer(null));
  await authLogin("a@example.invalid", "TEST-ONLY"); expect(sent(0)).toEqual([]);
  localStorage.setItem("jaymax_known_browser", JSON.stringify([1, "mark-a", null]));
  await authLogin("a@example.invalid", "TEST-ONLY"); expect(sent(1)).toEqual(["mark-a"]);
  expect(currentSession().token).toBe(token);
});
