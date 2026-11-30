export const openApiSpec = {
  openapi: "3.0.1",
  info: {
    title: "Vimpact Gate API",
    version: "v1",
    description: "Vimpact Care — Gate Pass reconciliation middleware (Node.js)",
  },
  components: {
    securitySchemes: {
      Bearer: {
        type: "apiKey",
        name: "Authorization",
        in: "header",
        description: "Enter: Bearer {your token}",
      },
    },
  },
  security: [{ Bearer: [] }],
  paths: {
    "/v1/Auth": {
      post: {
        tags: ["Auth"],
        summary: "ValidateMobile | SetPin | VerifyPin",
        security: [],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  Mode: {
                    type: "string",
                    enum: ["ValidateMobile", "SetPin", "VerifyPin"],
                  },
                  Mobile: { type: "string" },
                  Pin: { type: "string" },
                },
              },
            },
          },
        },
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/User": {
      post: {
        tags: ["User"],
        summary: "Add | Update | SetActive | ResetPin | Login",
        description:
          'Login is public and returns a token; every other Mode needs an Admin token. SetActive body: { Mode: "SetActive", UserId, IsActive: true|false }. Cannot deactivate yourself or the last active Admin.',
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/Dashboard": {
      get: {
        tags: ["Dashboard"],
        summary: "Counts and recent gate passes for the pages this role has",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/GatePass/{gatePassId}": {
      get: {
        tags: ["GatePass"],
        summary: "One saved gate pass",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/Me": {
      get: {
        tags: ["Role"],
        summary: "Signed-in office user's role and pages",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/Role": {
      post: {
        tags: ["Role"],
        summary: "Add | Update | Delete (needs the Roles & Pages page)",
        description: "{ Mode, RoleKey?, Name?, PageKeys? }",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/Role/list": {
      get: {
        tags: ["Role"],
        summary: "Roles with their page keys and user counts",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/Role/pages": {
      get: {
        tags: ["Role"],
        summary: "Every page that exists",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/User/list": {
      get: {
        tags: ["User"],
        summary: "List all users (active first)",
        responses: {
          200: { description: "OK" },
          204: { description: "No records" },
        },
      },
    },
    "/v1/GatePass": {
      post: {
        tags: ["GatePass"],
        summary: "InitiateUpload | CompleteUpload | Add | Delete | DeletePhoto",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/GatePass/list": {
      get: {
        tags: ["GatePass"],
        summary: "List this guard's gate passes",
        responses: {
          200: { description: "OK" },
          204: { description: "No records" },
        },
      },
    },
    "/v1/GatePass/all": {
      get: {
        tags: ["GatePass"],
        summary:
          "Gate passes (office). Add ?page= (with pageSize, from, to, search, pending) for one page",
        responses: {
          200: { description: "OK" },
          204: { description: "No records" },
        },
      },
    },
    "/v1/GatePass/{gatePassId}/photos": {
      get: {
        tags: ["GatePass"],
        summary: "Photos for one gate pass",
        parameters: [
          {
            name: "gatePassId",
            in: "path",
            required: true,
            schema: { type: "integer" },
          },
        ],
        responses: {
          200: { description: "OK" },
          204: { description: "No records" },
        },
      },
    },
    "/v1/GatePass/ocr": {
      post: {
        tags: ["GatePass"],
        summary: "Run OCR on first document",
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/GatePass/invoice": {
      post: {
        tags: ["GatePass"],
        summary: "Manual invoice save",
        responses: { 200: { description: "OK" } },
      },
    },
  },
};
