/**
 * The wellness schema (`somnus_wellness`, ADR 0034 §3). Every table carries
 * `user_id`: the erase (ADR 0035 §6) and the person-scope tests walk this
 * module, so a table added here is erased and checked without another list.
 */
export * from "./sync.schema.js";
