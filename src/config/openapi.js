// Every reply is the envelope { errorObj: [{ errorCode, errorMessage }], responseObj }.
// errorCode → HTTP: 0→200, 1→204 (no body), 644→400, 401→401, 403→403, anything else→422.

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const nullable = (schema) => ({ ...schema, nullable: true });

/** The envelope with its responseObj typed. */
const envelopeOf = (responseObj) => ({
  allOf: [ref("Envelope"), { type: "object", properties: { responseObj } }],
});

const json = (schema, example) => ({
  "application/json": example ? { schema, example } : { schema },
});

const errorResponses = {
  400: {
    description: "Validation error (errorCode 644)",
    content: json(ref("Envelope")),
  },
  401: {
    description: "Missing, invalid or expired token (errorCode 401)",
    content: json(ref("Envelope")),
  },
  403: {
    description: "Signed in but not allowed (errorCode 403)",
    content: json(ref("Envelope")),
  },
  422: {
    description: "A business rule refused the request (any other errorCode)",
    content: json(ref("Envelope")),
  },
};

const noRecords = { 204: { description: "No records (empty body)" } };

const okBody = (responseObj, description = "OK") => ({
  description,
  content: json(envelopeOf(responseObj)),
});

const bodyless = okBody(
  nullable({ type: "object" }),
  "Saved (responseObj is null)",
);

const secured = { security: [{ Bearer: [] }] };
const publicRoute = { security: [] };

const gatePassIdParam = {
  name: "gatePassId",
  in: "path",
  required: true,
  schema: { type: "integer" },
};

const query = (name, schema, description) => ({
  name,
  in: "query",
  required: false,
  schema,
  description,
});

const idParam = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "integer" },
};

/** A signed-in route with the plain envelope as its reply. */
const route = (tag, summary, { params, body } = {}) => ({
  tags: [tag],
  summary,
  ...secured,
  ...(params && { parameters: params }),
  ...(body && {
    requestBody: { required: true, content: json({ type: "object" }, body) },
  }),
  responses: { 200: okBody(nullable({})), ...errorResponses },
});

const get = (...args) => ({ get: route(...args) });
const post = (...args) => ({ post: route(...args) });

const otherPaths = {
  "/GatePass/purchases": post(
    "GatePass",
    "Purchase vouchers that could be a gate pass's invoice",
    { body: { InvoiceNo: "INV-001", VendorName: "Acme" } },
  ),
  "/Dump/types": get("Dump", "The kinds of file that can be uploaded"),
  "/Dump/list": get("Dump", "Upload history, one page"),
  "/Dump/records": get("Dump", "One document's records across all uploads"),
  "/Dump/{id}": get("Dump", "One upload", { params: [idParam] }),
  "/Dump/{id}/rows": get("Dump", "One upload's rows", { params: [idParam] }),
  "/Dump/{id}/filled": get("Dump", "Receipt voucher rows with bank columns", {
    params: [idParam],
  }),
  "/Dump/{id}/file": get("Dump", "A short-lived link to the uploaded file", {
    params: [idParam],
  }),
  "/Dump": post("Dump", "Initiate | Complete | Retry | Cancel | Delete", {
    body: {
      Mode: "Initiate",
      TypeKey: "invoice",
      FileName: "a.xlsx",
      Size: 1024,
    },
  }),
  "/Label/invoices": get("Label", "Item lines of invoices between two days"),
  "/Label/upload/{id}": get("Label", "How a file saved from labels is doing", {
    params: [idParam],
  }),
  "/Label/upload": post("Label", "Initiate | Complete | Cancel", {
    body: { Mode: "Initiate", FileName: "a.xlsx", Size: 1024 },
  }),
  "/Report/reconciliation": post(
    "Report",
    "The reconciliation, filtered (reply is gzipped)",
    { body: { from: "2026-04-01", party: "" } },
  ),
  "/Report/reconciliation/working": post(
    "Report",
    "The sums behind one invoice's status",
    { body: { bill: "INV/1" } },
  ),
  "/Stock/masters": {
    ...get("Stock", "Every unit, group and item"),
    ...post(
      "Stock",
      "AddUnit | UpdateUnit | AddGroup | UpdateGroup | AddItem | UpdateItem",
      {
        body: { Mode: "AddGroup", GroupName: "RAW MATERIAL" },
      },
    ),
  },
  "/Stock/entry/options": get(
    "Stock",
    "Groups and items that stock can be added for",
  ),
  "/Stock/entry": post(
    "Stock",
    "Add one item's stock on a date as a new entry, waiting for review",
    {
      body: { CountDate: "2026-12-28", ItemId: 1, Quantity: 10 },
    },
  ),
  "/Stock/entry/drafts": get("Stock", "Entries waiting for review"),
  "/Stock/entry/edit": post("Stock", "Change an entry waiting for review", {
    body: { CountId: 1, CountDate: "2026-12-28", ItemId: 1, Quantity: 10 },
  }),
  "/Stock/entry/publish": post("Stock", "Publish the named entries", {
    body: { CountIds: [1, 2] },
  }),
  "/Stock/entry/remove": post("Stock", "Remove an unpublished entry", {
    body: { CountId: 1 },
  }),
  "/Stock/view/dates": get(
    "Stock",
    "Dates that have stock, with how many entries",
  ),
  "/Stock/view": get(
    "Stock",
    "Published entries between two dates, newest first",
    {
      params: [
        query("from", { type: "string", format: "date" }),
        query("to", { type: "string", format: "date" }),
        query("search", { type: "string" }),
        query("group", { type: "string" }),
      ],
    },
  ),
  "/Stock/view/options": get("Stock", "Items a published entry can be put on"),
  "/Stock/view/edit": post("Stock", "Change a published entry (Admin only)", {
    body: { CountId: 1, CountDate: "2026-12-28", ItemId: 1, Quantity: 10 },
  }),
  "/Stock/view/void": post("Stock", "Delete a stock entry (Admin only)", {
    body: { CountId: 1, Reason: "Wrong quantity" },
  }),
  "/Report/purchases": get("Report", "Every purchase voucher"),
  "/Report/purchases/items": get("Report", "The items of one voucher"),
  "/Report/missed-gate-passes": get(
    "Report",
    "Purchase invoices whose gate pass has not been uploaded",
  ),
  "/Report/receipts": get(
    "Report",
    "Paid invoices with their receipts and payments, and those in no receipt",
  ),
  "/Report/operational": post(
    "Report",
    "The reconciliation's overdue invoices, without payment figures (reply is gzipped)",
    { body: { from: "2026-04-01", party: "" } },
  ),
  "/Report/parties": get("Report", "The main parties"),
  "/Report/outstanding": get(
    "Report",
    "Money received and outstanding, by status, month and age",
    {
      params: [
        query("from", { type: "string", format: "date" }),
        query("to", { type: "string", format: "date" }),
      ],
    },
  ),
  "/Report/settings": {
    ...get("Report", "Days before a wait is pending or due"),
    ...post("Report", "Save those days", {
      body: { irnDays: 12, paymentDays: 7 },
    }),
  },
};

export const openApiSpec = {
  openapi: "3.0.1",
  info: {
    title: "Vimpact Gate API",
    version: "v1",
    description:
      "Vimpact Care — Gate Pass API. Every reply is an envelope: `errorObj[0].errorCode` is 0 for success, 1 for no records (HTTP 204, empty body), 644 for validation (400), 401, 403, or any other code for a refused business rule (422). Field names in request bodies are PascalCase (camelCase is also accepted); response fields are camelCase.",
  },
  tags: [
    { name: "Auth", description: "Guard app sign-in (mobile + PIN)" },
    { name: "User", description: "Office users (Admin / Users page)" },
    { name: "Role", description: "Roles and the pages each role can open" },
    { name: "Me", description: "The signed-in office user" },
    { name: "Dashboard", description: "Figures for the dashboard" },
    { name: "GatePass", description: "Gate passes, photos, OCR and invoices" },
    { name: "Dump", description: "Excel uploads and their rows" },
    { name: "Label", description: "Label printing" },
    { name: "Report", description: "Invoice reconciliation" },
    { name: "Stock", description: "Stock masters and stock entries" },
  ],
  components: {
    securitySchemes: {
      Bearer: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description:
          "Token from POST /Auth (guards) or POST /User with Mode Login (office).",
      },
    },
    schemas: {
      ErrorItem: {
        type: "object",
        properties: {
          errorCode: { type: "integer", example: 0 },
          errorMessage: { type: "string", example: "Record found." },
        },
      },
      Envelope: {
        type: "object",
        properties: {
          errorObj: { type: "array", items: ref("ErrorItem") },
          responseObj: nullable({}),
        },
      },
      Page: {
        type: "object",
        properties: {
          key: { type: "string", example: "gatepass.entries" },
          section: { type: "string" },
          title: { type: "string" },
          path: { type: "string", example: "/gate-pass" },
          description: nullable({ type: "string" }),
          comingSoon: { type: "boolean" },
        },
      },
      Access: {
        type: "object",
        properties: {
          userId: { type: "integer" },
          name: { type: "string" },
          role: { type: "string", example: "Admin" },
          roleName: { type: "string", example: "Admin" },
          homePath: nullable({ type: "string" }),
          pages: { type: "array", items: ref("Page") },
        },
      },
      GatePassItem: {
        type: "object",
        properties: {
          gatePassId: { type: "integer" },
          gatePassNo: { type: "string" },
          status: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
          photoCount: { type: "integer" },
          firstPhotoUrl: nullable({ type: "string" }),
          editUsed: { type: "boolean" },
          guardName: {
            type: "string",
            description: "Only on office lists",
          },
          invoiceNo: nullable({ type: "string" }),
          invoiceDate: nullable({ type: "string", format: "date-time" }),
          vendorName: nullable({ type: "string" }),
          amount: nullable({ type: "number" }),
          ocrStatus: { type: "string", example: "pending" },
        },
      },
      GatePassPage: {
        type: "object",
        properties: {
          items: { type: "array", items: ref("GatePassItem") },
          total: { type: "integer" },
          page: { type: "integer" },
          pageSize: { type: "integer" },
        },
      },
      Photo: {
        type: "object",
        properties: {
          photoId: { type: "integer" },
          url: { type: "string" },
        },
      },
      UserItem: {
        type: "object",
        properties: {
          userId: { type: "integer" },
          name: { type: "string" },
          mobile: { type: "string" },
          role: { type: "string" },
          gateName: nullable({ type: "string" }),
          designation: nullable({ type: "string" }),
          email: nullable({ type: "string" }),
          username: nullable({ type: "string" }),
          isActive: { type: "boolean" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      RoleItem: {
        type: "object",
        properties: {
          key: { type: "string", example: "Manager" },
          name: { type: "string" },
          appType: { type: "string", enum: ["office", "guard"] },
          isSystem: { type: "boolean" },
          userCount: { type: "integer" },
          pageKeys: { type: "array", items: { type: "string" } },
        },
      },
      PageItem: {
        type: "object",
        properties: {
          key: { type: "string" },
          section: { type: "string" },
          title: { type: "string" },
          adminOnly: { type: "boolean" },
          comingSoon: { type: "boolean" },
        },
      },
      GuardSession: {
        type: "object",
        properties: {
          token: { type: "string" },
          guardId: { type: "integer" },
          name: { type: "string" },
          gateName: nullable({ type: "string" }),
        },
      },
    },
  },
  security: [{ Bearer: [] }],
  paths: {
    "/Auth": {
      post: {
        tags: ["Auth"],
        summary: "Guard sign-in: ValidateMobile | VerifyPin",
        description:
          "ValidateMobile checks the number; VerifyPin returns a token. The office sets PINs (/User). Five wrong tries lock the account for 15 minutes. Mobile is 10 digits; Pin is 4 digits.",
        ...publicRoute,
        requestBody: {
          required: true,
          content: json(
            {
              type: "object",
              required: ["Mode", "Mobile"],
              properties: {
                Mode: {
                  type: "string",
                  enum: ["ValidateMobile", "VerifyPin"],
                },
                Mobile: {
                  type: "string",
                  pattern: "^\\d{10}$",
                  example: "9876543210",
                },
                Pin: {
                  type: "string",
                  pattern: "^\\d{4}$",
                  example: "1234",
                  description: "Required for VerifyPin",
                },
              },
            },
            { Mode: "VerifyPin", Mobile: "9876543210", Pin: "1234" },
          ),
        },
        responses: {
          200: okBody(
            {
              oneOf: [
                {
                  type: "object",
                  description: "ValidateMobile",
                  properties: {
                    guardId: { type: "integer" },
                    name: { type: "string" },
                    gateName: nullable({ type: "string" }),
                    hasPin: { type: "boolean" },
                  },
                },
                ref("GuardSession"),
              ],
            },
            "ValidateMobile returns the guard; VerifyPin returns a token",
          ),
          ...errorResponses,
        },
      },
    },
    "/User": {
      post: {
        tags: ["User"],
        summary: "Add | Update | SetActive | ResetPin | Login",
        description:
          "Login is public and returns a token plus the user's access; every other Mode needs a token with the Users page. Required fields by Mode — Login: Username, Password. Add: Name, Mobile, Role (+ Username/Password for office roles). Update: UserId plus the Add fields. SetActive: UserId, IsActive (cannot deactivate yourself or the last active Admin). ResetPin: UserId, Pin (guards only; sets a new PIN). A new guard, or a guard's new mobile, needs Pin on Add/Update. Five wrong login tries lock an account for 15 minutes.",
        security: [{ Bearer: [] }, {}],
        requestBody: {
          required: true,
          content: json(
            {
              type: "object",
              required: ["Mode"],
              properties: {
                Mode: {
                  type: "string",
                  enum: ["Add", "Update", "SetActive", "ResetPin", "Login"],
                },
                UserId: { type: "integer" },
                Name: { type: "string" },
                Mobile: { type: "string", example: "9876543210" },
                Role: { type: "string", example: "Guard" },
                GateName: { type: "string" },
                Designation: { type: "string" },
                Email: { type: "string" },
                Username: { type: "string" },
                Password: { type: "string", format: "password" },
                Pin: { type: "string", pattern: "^\\d{4}$" },
                IsActive: { type: "boolean" },
              },
            },
            { Mode: "Login", Username: "admin", Password: "secret" },
          ),
        },
        responses: {
          200: okBody(
            {
              oneOf: [
                {
                  allOf: [
                    ref("Access"),
                    {
                      type: "object",
                      description: "Login",
                      properties: {
                        token: { type: "string" },
                        email: nullable({ type: "string" }),
                        gateName: nullable({ type: "string" }),
                        designation: nullable({ type: "string" }),
                      },
                    },
                  ],
                },
                {
                  type: "object",
                  description: "Add / SetActive",
                  properties: {
                    userId: { type: "integer" },
                    isActive: { type: "boolean" },
                  },
                },
                {
                  type: "object",
                  nullable: true,
                  description: "Update / ResetPin",
                },
              ],
            },
            "Shape depends on Mode",
          ),
          ...errorResponses,
        },
      },
    },
    "/User/list": {
      get: {
        tags: ["User"],
        summary: "List all users (active first)",
        ...secured,
        responses: {
          200: okBody({ type: "array", items: ref("UserItem") }),
          ...noRecords,
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/Me": {
      get: {
        tags: ["Me"],
        summary: "Signed-in office user's role and pages",
        ...secured,
        responses: {
          200: okBody(ref("Access")),
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/Role": {
      post: {
        tags: ["Role"],
        summary: "Add | Update | Delete (needs the Roles & Pages page)",
        description:
          "Add: Name, PageKeys. Update: RoleKey, Name, PageKeys. Delete: RoleKey. Built-in roles cannot be changed or deleted.",
        ...secured,
        requestBody: {
          required: true,
          content: json(
            {
              type: "object",
              required: ["Mode"],
              properties: {
                Mode: { type: "string", enum: ["Add", "Update", "Delete"] },
                RoleKey: { type: "string", example: "Manager" },
                Name: { type: "string", example: "Manager" },
                PageKeys: {
                  type: "array",
                  items: { type: "string" },
                  example: ["dashboard", "gatepass.entries"],
                },
              },
            },
            { Mode: "Add", Name: "Manager", PageKeys: ["dashboard"] },
          ),
        },
        responses: {
          200: okBody(
            nullable({
              type: "object",
              properties: { key: { type: "string" } },
              description: "{ key } for Add/Update; null for Delete",
            }),
          ),
          ...errorResponses,
        },
      },
    },
    "/Role/list": {
      get: {
        tags: ["Role"],
        summary: "Roles with their page keys and user counts",
        ...secured,
        responses: {
          200: okBody({ type: "array", items: ref("RoleItem") }),
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/Role/pages": {
      get: {
        tags: ["Role"],
        summary: "Every page that exists",
        ...secured,
        responses: {
          200: okBody({ type: "array", items: ref("PageItem") }),
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/Dashboard": {
      get: {
        tags: ["Dashboard"],
        summary: "Figures for the pages this role has",
        description:
          "gatePasses is present with the Gate Pass Entries page; users with the Users page. from, to and tz (minutes ahead of UTC) limit the gate passes to those days. The reconciliation figures are at /Report/outstanding.",
        parameters: [
          query("from", { type: "string", format: "date" }),
          query("to", { type: "string", format: "date" }),
          query("tz", { type: "integer" }),
        ],
        ...secured,
        responses: {
          200: okBody({
            type: "object",
            properties: {
              gatePasses: {
                type: "object",
                properties: {
                  total: { type: "integer" },
                  untagged: { type: "integer" },
                  oldest: {
                    type: "string",
                    format: "date-time",
                    nullable: true,
                  },
                },
              },
              users: {
                type: "object",
                properties: {
                  active: { type: "integer" },
                  guards: { type: "integer" },
                },
              },
            },
          }),
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/GatePass": {
      post: {
        tags: ["GatePass"],
        summary:
          "Guard: InitiateUpload | CompleteUpload | Delete | DeletePhoto",
        description:
          "InitiateUpload (PhotoCount 1-20, optional GatePassId to retry) returns presigned upload URLs; upload the JPEGs, then CompleteUpload with the relativePath of each. Delete needs GatePassId; DeletePhoto needs GatePassId and PhotoId.",
        ...secured,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["Mode"],
                properties: {
                  Mode: {
                    type: "string",
                    enum: [
                      "InitiateUpload",
                      "CompleteUpload",
                      "Delete",
                      "DeletePhoto",
                    ],
                  },
                  GatePassId: { type: "integer" },
                  PhotoCount: { type: "integer", minimum: 1, maximum: 20 },
                  PhotoId: { type: "integer" },
                  Photos: {
                    type: "array",
                    description:
                      "CompleteUpload: relativePath values from InitiateUpload",
                    items: { type: "string" },
                  },
                },
              },
              example: { Mode: "InitiateUpload", PhotoCount: 2 },
            },
          },
        },
        responses: {
          200: okBody(
            nullable({
              type: "object",
              properties: {
                gatePassId: { type: "integer" },
                gatePassNo: { type: "string" },
                status: { type: "string", example: "queued" },
                alreadySubmitted: { type: "boolean" },
                uploadUrls: {
                  type: "array",
                  description: "InitiateUpload only",
                  items: {
                    type: "object",
                    properties: {
                      index: { type: "integer" },
                      fileName: { type: "string" },
                      relativePath: { type: "string" },
                      uploadUrl: { type: "string" },
                    },
                  },
                },
              },
              description: "Shape depends on Mode; null for Delete/DeletePhoto",
            }),
          ),
          ...errorResponses,
        },
      },
    },
    "/GatePass/list": {
      get: {
        tags: ["GatePass"],
        summary: "List this guard's gate passes",
        ...secured,
        responses: {
          200: okBody({ type: "array", items: ref("GatePassItem") }),
          ...noRecords,
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/GatePass/all": {
      get: {
        tags: ["GatePass"],
        summary: "Gate passes (office)",
        description: "One page at a time: { items, total, page, pageSize }.",
        ...secured,
        parameters: [
          query("page", { type: "integer", minimum: 1 }, "Page number, from 1"),
          query("pageSize", {
            type: "integer",
            minimum: 1,
            maximum: 1000,
            default: 20,
          }),
          query(
            "from",
            { type: "string", format: "date" },
            "First day, YYYY-MM-DD",
          ),
          query(
            "to",
            { type: "string", format: "date" },
            "Last day, YYYY-MM-DD",
          ),
          query(
            "search",
            { type: "string", maxLength: 100 },
            "Gate pass number or guard name",
          ),
          query(
            "pending",
            { type: "boolean" },
            "Only passes with no invoice yet",
          ),
          query(
            "sort",
            {
              type: "string",
              enum: ["no", "date", "guard", "documents", "invoice"],
            },
            "Heading to order by; newest first without it",
          ),
          query("dir", { type: "string", enum: ["down"] }, "Largest first"),
          query(
            "tz",
            { type: "integer", minimum: -720, maximum: 840 },
            "Minutes ahead of UTC",
          ),
        ],
        responses: {
          200: okBody(ref("GatePassPage")),
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/GatePass/{gatePassId}": {
      get: {
        tags: ["GatePass"],
        summary: "One saved gate pass",
        ...secured,
        parameters: [gatePassIdParam],
        responses: {
          200: okBody(ref("GatePassItem")),
          ...errorResponses,
        },
      },
    },
    "/GatePass/{gatePassId}/photos": {
      get: {
        tags: ["GatePass"],
        summary: "Photos for one gate pass",
        description: "Guards see only their own passes.",
        ...secured,
        parameters: [gatePassIdParam],
        responses: {
          200: okBody({ type: "array", items: ref("Photo") }),
          ...noRecords,
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/GatePass/ocr": {
      post: {
        tags: ["GatePass"],
        summary: "Run OCR on the first document of a gate pass",
        ...secured,
        requestBody: {
          required: true,
          content: json(
            {
              type: "object",
              required: ["GatePassId"],
              properties: { GatePassId: { type: "integer" } },
            },
            { GatePassId: 12 },
          ),
        },
        responses: {
          200: okBody({
            type: "object",
            properties: {
              gatePassId: { type: "integer" },
              invoiceNo: nullable({ type: "string" }),
              invoiceDate: nullable({ type: "string", format: "date-time" }),
              vendorName: nullable({ type: "string" }),
              amount: nullable({ type: "number" }),
              ocrStatus: { type: "string", enum: ["ok", "failed", "pending"] },
            },
          }),
          ...errorResponses,
        },
      },
    },
    "/GatePass/delete": {
      post: {
        tags: ["GatePass"],
        summary: "Hide a gate pass, with the reason (office)",
        ...secured,
        requestBody: {
          required: true,
          content: json(
            {
              type: "object",
              required: ["GatePassId", "Reason"],
              properties: {
                GatePassId: { type: "integer" },
                Reason: { type: "string", maxLength: 300 },
              },
            },
            { GatePassId: 12, Reason: "Entered twice" },
          ),
        },
        responses: { 200: bodyless, ...errorResponses },
      },
    },
    "/GatePass/invoice": {
      post: {
        tags: ["GatePass"],
        summary: "Save invoice details by hand",
        ...secured,
        requestBody: {
          required: true,
          content: json(
            {
              type: "object",
              required: ["GatePassId"],
              properties: {
                GatePassId: { type: "integer" },
                InvoiceNo: nullable({ type: "string" }),
                InvoiceDate: nullable({ type: "string", format: "date" }),
                VendorName: nullable({ type: "string" }),
                Amount: nullable({ type: "number" }),
              },
            },
            {
              GatePassId: 12,
              InvoiceNo: "INV-001",
              InvoiceDate: "2026-12-01",
              VendorName: "Acme",
              Amount: 1500.5,
            },
          ),
        },
        responses: { 200: bodyless, ...errorResponses },
      },
    },
    ...otherPaths,
  },
};
