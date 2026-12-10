import { describe, expect, it } from "vitest";
import { assertSafeTestUrl } from "./guard";

describe("PG_TEST_URL guard", () => {
  it("accepts a localhost test database", () => {
    expect(assertSafeTestUrl("postgres://u:p@127.0.0.1:5432/paydeck_test").pathname).toBe("/paydeck_test");
    expect(assertSafeTestUrl("postgresql://u:p@localhost/my_TEST_db")).toBeInstanceOf(URL);
  });
  it.each([
    [undefined, /not set/],
    ["", /not set/],
    ["not a url", /valid URL/],
    ["mysql://u:p@localhost/test", /postgres/],
    ["postgres://u:p@db.example.com/paydeck_test", /localhost/],
    ["postgres://u:p@10.0.0.5/paydeck_test", /localhost/],
    ["postgres://u:p@localhost/postgres", /contain 'test'/],
    ["postgres://u:p@localhost/", /contain 'test'/],
    ["postgres://u:p@localhost.evil.com/test", /localhost/],
  ])("refuses %s", (url, msg) => {
    expect(() => assertSafeTestUrl(url as string | undefined)).toThrow(msg);
  });
});
