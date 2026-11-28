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
        summary: "Add | Update | SetActive | Login",
        description:
          'SetActive body: { Mode: "SetActive", UserId, IsActive: true|false, ActingUserId }. Cannot deactivate yourself or the last active Admin.',
        security: [],
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/User/list": {
      get: {
        tags: ["User"],
        summary: "List all users (active first)",
        security: [],
        responses: {
          200: { description: "OK" },
          204: { description: "No records" },
        },
      },
    },
    "/v1/GatePass": {
      post: {
        tags: ["GatePass"],
        summary: "Add | Delete | DeletePhoto (multipart)",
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
        summary: "List all gate passes (office)",
        security: [],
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
        security: [],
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
        security: [],
        responses: { 200: { description: "OK" } },
      },
    },
    "/v1/GatePass/invoice": {
      post: {
        tags: ["GatePass"],
        summary: "Manual invoice save",
        security: [],
        responses: { 200: { description: "OK" } },
      },
    },
  },
};
