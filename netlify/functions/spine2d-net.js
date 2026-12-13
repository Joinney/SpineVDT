const { extractId, fetchSpine2dAsset } = require("../../lib/spine2d-net");

exports.handler = async (event) => {
  const qs = event.queryStringParameters || {};
  const id = extractId(qs.id || "");
  if (!id) {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        ok: false,
        error: "Không tìm thấy asset ID trong link (dạng .../assets/<uuid> hoặc UUID).",
      }),
    };
  }

  try {
    const asset = await fetchSpine2dAsset(id);
    if (qs.download === "zip") {
      const zipBuf = asset.buildZipBuffer();
      const zipName = `${asset.baseName}.zip`;
      return {
        statusCode: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
          "Access-Control-Allow-Origin": "*",
        },
        body: zipBuf.toString("base64"),
        isBase64Encoded: true,
      };
    }

    const { buildZipBuffer, ...jsonPayload } = asset;
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify(jsonPayload),
    };
  } catch (err) {
    return {
      statusCode: 502,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ ok: false, error: err.message || String(err) }),
    };
  }
};
