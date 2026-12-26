// server.js
const crypto = require("crypto");
const https = require("https");
const express = require("express");

const app = express();
const PORT = process.env.PORT || 8080;
const REQUIRE_IAP_JWT = process.env.REQUIRE_IAP_JWT === "true";
const GCP_PROJECT_NUMBER = process.env.GCP_PROJECT_NUMBER || "";
const IAP_AUDIENCE = process.env.IAP_AUDIENCE || "";
const IAP_JWKS_URL = "https://www.gstatic.com/iap/verify/public_key-jwk";
const IAP_ISSUER = "https://cloud.google.com/iap";

let cachedKeys = null;
let cacheExpiryMs = 0;

function fetchIapJwks() {
  if (cachedKeys && Date.now() < cacheExpiryMs) {
    return Promise.resolve(cachedKeys);
  }

  return new Promise((resolve, reject) => {
    https
      .get(IAP_JWKS_URL, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Failed to fetch IAP JWKS: HTTP ${res.statusCode}`));
        }
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            const keyMap = new Map();
            for (const jwk of parsed.keys || []) {
              if (jwk.kid) {
                keyMap.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: "jwk" }));
              }
            }
            cachedKeys = keyMap;
            cacheExpiryMs = Date.now() + 5 * 60 * 1000;
            resolve(keyMap);
          } catch (err) {
            reject(err);
          }
        });
      })
      .on("error", reject);
  });
}

function decodeBase64Url(segment) {
  return Buffer.from(segment, "base64url");
}

async function verifyIapJwt(token) {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed JWT");
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString("utf8"));
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString("utf8"));

  if (header.alg !== "ES256" || !header.kid) {
    throw new Error("Unsupported JWT algorithm or missing kid");
  }

  const keys = await fetchIapJwks();
  let publicKey = keys.get(header.kid);
  if (!publicKey) {
    // Refresh once on key rotation
    cacheExpiryMs = 0;
    const refreshed = await fetchIapJwks();
    publicKey = refreshed.get(header.kid);
  }
  if (!publicKey) {
    throw new Error("Unknown IAP signing key");
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signature = decodeBase64Url(signatureB64);
  const verified = crypto.verify(
    "sha256",
    signingInput,
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    signature
  );
  if (!verified) {
    throw new Error("Invalid JWT signature");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.iss !== IAP_ISSUER) {
    throw new Error("Invalid JWT issuer");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec - 30) {
    throw new Error("Expired JWT");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 30) {
    throw new Error("JWT issued in the future");
  }

  if (IAP_AUDIENCE) {
    if (payload.aud !== IAP_AUDIENCE) {
      throw new Error("Invalid JWT audience");
    }
  } else if (GCP_PROJECT_NUMBER) {
    if (
      typeof payload.aud !== "string" ||
      !payload.aud.startsWith(`/projects/${GCP_PROJECT_NUMBER}/global/backendServices/`)
    ) {
      throw new Error("JWT audience project mismatch");
    }
  }

  return payload;
}

app.use(express.json());

// Enforce Zero Trust IAP JWT verification on incoming requests
app.use(async (req, res, next) => {
  if (!REQUIRE_IAP_JWT) {
    return next();
  }

  const assertion = req.get("x-goog-iap-jwt-assertion");
  if (!assertion) {
    return res.status(401).json({ error: "Missing x-goog-iap-jwt-assertion header" });
  }

  try {
    req.iapUser = await verifyIapJwt(assertion);
    return next();
  } catch (err) {
    console.error("IAP JWT verification failed:", err.message);
    return res.status(403).json({ error: "Invalid IAP assertion" });
  }
});

// Sample route
app.get("/", (req, res) => {
  res.json({
    message: "Hello from Express + Docker!",
    user: req.iapUser ? req.iapUser.email : null,
  });
});

// Another route
app.post("/echo", (req, res) => {
  res.json({
    received: req.body,
    user: req.iapUser ? req.iapUser.email : null,
  });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
