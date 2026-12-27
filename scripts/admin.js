import { token } from "../src/common.js";
if (!process.env.JWT_SECRET) throw Error("Set JWT_SECRET to match the service");
console.log(token({ id: "admin", role: "admin" }, process.env.JWT_SECRET));
