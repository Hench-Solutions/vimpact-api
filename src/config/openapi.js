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
    { name: "Dashboard", description: "Counts and recent gate passes" },
    { name: "GatePass", description: "Gate passes, photos, OCR and invoices" },
  ],
  components: {
    securitySchemes: {
      Bearer: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description:
          "Token from POST /v1/Auth (guards) or POST /v1/User with Mode Login (office).",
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
    "/v1/Auth": {
      post: {
        tags: ["Auth"],
        summary: "Guard sign-in: ValidateMobile | SetPin | VerifyPin",
        description:
          "ValidateMobile checks the number and says whether a PIN is set. SetPin (first time only) and VerifyPin return a token. Mobile is 10 digits; Pin is 4 digits.",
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
                  enum: ["ValidateMobile", "SetPin", "VerifyPin"],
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
                  description: "Required for SetPin and VerifyPin",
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
            "ValidateMobile returns guard + hasPin; SetPin/VerifyPin return a token",
          ),
          ...errorResponses,
        },
      },
    },
    "/v1/User": {
      post: {
        tags: ["User"],
        summary: "Add | Update | SetActive | ResetPin | Login",
        description:
          "Login is public and returns a token plus the user's access; every other Mode needs a token with the Users page. Required fields by Mode — Login: Username, Password. Add: Name, Mobile, Role (+ Username/Password for office roles). Update: UserId plus the Add fields. SetActive: UserId, IsActive (cannot deactivate yourself or the last active Admin). ResetPin: UserId (guards only).",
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
    "/v1/User/list": {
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
    "/v1/Me": {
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
    "/v1/Role": {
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
    "/v1/Role/list": {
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
    "/v1/Role/pages": {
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
    "/v1/Dashboard": {
      get: {
        tags: ["Dashboard"],
        summary: "Counts and recent gate passes for the pages this role has",
        description:
          "gatePasses is present with the Gate Pass Entries page; users with the Users page.",
        ...secured,
        parameters: [
          query(
            "tz",
            { type: "integer", minimum: -720, maximum: 840 },
            "Minutes the viewer is ahead of UTC",
          ),
        ],
        responses: {
          200: okBody({
            type: "object",
            properties: {
              gatePasses: {
                type: "object",
                properties: {
                  today: { type: "integer" },
                  last7Days: { type: "integer" },
                  total: { type: "integer" },
                  awaitingInvoice: { type: "integer" },
                  daily: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        date: { type: "string", format: "date" },
                        count: { type: "integer" },
                      },
                    },
                  },
                  recent: { type: "array", items: ref("GatePassItem") },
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
    "/v1/GatePass": {
      post: {
        tags: ["GatePass"],
        summary:
          "Guard: InitiateUpload | CompleteUpload | Add | Delete | DeletePhoto",
        description:
          "InitiateUpload (PhotoCount 1-20, optional GatePassId to retry) returns presigned upload URLs; upload the JPEGs, then CompleteUpload with the relativePath of each. Add is the older direct upload: multipart/form-data with Photos files. Delete needs GatePassId; DeletePhoto needs GatePassId and PhotoId.",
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
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["Mode", "Photos"],
                properties: {
                  Mode: { type: "string", enum: ["Add"] },
                  Photos: {
                    type: "array",
                    items: { type: "string", format: "binary" },
                    description: "Up to 20 files, 50 MB each",
                  },
                },
              },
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
    "/v1/GatePass/list": {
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
    "/v1/GatePass/all": {
      get: {
        tags: ["GatePass"],
        summary: "Gate passes (office)",
        description:
          "Without `page` the whole list is returned as an array; with `page` one page is returned as { items, total, page, pageSize }.",
        ...secured,
        parameters: [
          query(
            "page",
            { type: "integer", minimum: 1 },
            "Switches to the paged reply",
          ),
          query("pageSize", {
            type: "integer",
            minimum: 1,
            maximum: 100,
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
            "tz",
            { type: "integer", minimum: -720, maximum: 840 },
            "Minutes ahead of UTC",
          ),
        ],
        responses: {
          200: okBody({
            oneOf: [
              { type: "array", items: ref("GatePassItem") },
              ref("GatePassPage"),
            ],
          }),
          ...noRecords,
          401: errorResponses[401],
          403: errorResponses[403],
        },
      },
    },
    "/v1/GatePass/{gatePassId}": {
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
    "/v1/GatePass/{gatePassId}/photos": {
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
    "/v1/GatePass/ocr": {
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
    "/v1/GatePass/invoice": {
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
  },
};
