import axios from "axios";
import * as api from "./api";
jest.mock("axios");
beforeEach(()=>{jest.clearAllMocks();});
test("PostgreSQL state merge retains archive capabilities and exact quantities",async()=>{
  const shared={revision:2,areas:[],salesPeriod:{dishSales:{}},adjustments:[{qty:"123456789012345.000000000001"}],reportingPeriods:[{status:"closed"}],legacyStateCapabilities:{inventoryRetired:true,adjustmentsAvailable:false,reportingPeriodsAvailable:false},legacyStateBasis:{adjustments:{basis:"legacy_adjustments",archived:true,operational:false}}};
  axios.get.mockImplementation(url=>Promise.resolve({data:url.includes("/api/state/")?shared:url.includes("/prep/")?{prepStock:null,prepLogs:null}:[]}));
  const result=await api.fetchState("berts");expect(result.adjustments).toBe(shared.adjustments);expect(result.legacyStateCapabilities).toBe(shared.legacyStateCapabilities);expect(result.legacyStateBasis).toBe(shared.legacyStateBasis);
  expect(result.prepStock).toBeNull();expect(result.adjustments[0].qty).toBe("123456789012345.000000000001");
});
test("a failed shared-state read does not become an empty successful inventory load",async()=>{
  axios.get.mockRejectedValue(new Error("Shared state unavailable"));await expect(api.fetchState("berts")).rejects.toThrow("Shared state unavailable");expect(axios.get).toHaveBeenCalledTimes(1);
});
describe("which logins load invoices with the location", () => {
  // Read with native purchases off, the setting where the location load carries invoices at all.
  let legacy, get;
  beforeEach(() => {
    const kept = process.env.REACT_APP_NATIVE_PURCHASES; process.env.REACT_APP_NATIVE_PURCHASES = "false";
    jest.isolateModules(() => { const ax = require("axios"); get = (ax.default || ax).get; legacy = require("./api"); });
    if (kept === undefined) delete process.env.REACT_APP_NATIVE_PURCHASES; else process.env.REACT_APP_NATIVE_PURCHASES = kept;
    get.mockImplementation(url => url.includes("/invoices/")
      ? Promise.reject(Object.assign(new Error("refused"), { response: { status: 403 } }))
      : Promise.resolve({ data: url.includes("/api/state/") ? { revision: 1 } : url.includes("/prep/") ? { prepStock: null, prepLogs: null } : [] }));
  });
  afterEach(() => legacy.authLogout());
  const signIn = role => legacy.storeSession({ user: { role, locations: ["berts"] } });
  const askedForInvoices = () => get.mock.calls.some(([url]) => url.includes("/invoices/"));
  test("a staff email login loads its items and recipes without asking for invoices", async () => {
    signIn("staff");
    const result = await legacy.fetchState("berts");
    expect(result.items).toEqual([]); expect(result.purchases).toEqual([]); expect(askedForInvoices()).toBe(false);
    // The whole load, as backend/tests/test_staff_login_workflow.py (STORE_LOAD) walks it through the server.
    expect(get.mock.calls.map(([url]) => url.slice(url.indexOf("/api/"))).sort())
      .toEqual(["/api/pg/dishes/berts", "/api/pg/items/berts", "/api/pg/prep/berts/state", "/api/state/berts"]);
  });
  test("a manager's load still asks for invoices", async () => {
    signIn("manager");
    await expect(legacy.fetchState("berts")).rejects.toThrow("refused"); expect(askedForInvoices()).toBe(true);
  });
});
