const { withTransaction } = require("../config/db");
const { normalizePhone } = require("../utils/phone");

function computeTierFromPoints(points) {
  const p = Number(points || 0);
  if (p >= 2000) return "PLATINUM";
  if (p >= 1000) return "GOLD";
  return "SILVER";
}

function calculateEarnedPoints(amount) {
  const num = Number(amount || 0);
  if (num <= 0) return 0;
  return Math.max(1, Math.round((num * 0.05) / 100));
}

async function earnPoints({
  client = null,
  userId,
  amount,
  refType,
  refCode,
  description,
}) {
  if (!userId || !refType || !refCode) return { earned: 0, skipped: true };
  const pointsDelta = calculateEarnedPoints(amount);
  if (pointsDelta <= 0) return { earned: 0, skipped: true };

  const runner = async (dbClient) => {
    const userRes = await dbClient.query(
      "SELECT user_id, points, tier_id FROM users WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    if (userRes.rowCount === 0) return { earned: 0, skipped: true };

    const dupRes = await dbClient.query(
      "SELECT 1 FROM point_logs WHERE ref_type = $1 AND ref_code = $2 LIMIT 1",
      [refType, refCode],
    );
    if (dupRes.rowCount > 0) {
      return { earned: 0, skipped: true, reason: "ALREADY_EARNED" };
    }

    const user = userRes.rows[0];
    const nextPoints = Number(user.points || 0) + pointsDelta;
    const nextTier = computeTierFromPoints(nextPoints);

    const title =
      description ||
      (refType === "ORDER"
        ? `Đơn giao hàng #${refCode}`
        : `Đặt bàn #${refCode}`);

    await dbClient.query(
      `
      INSERT INTO point_logs (user_id, title, points_delta, ref_type, ref_code)
      VALUES ($1, $2, $3, $4, $5)
      `,
      [userId, title, pointsDelta, refType, refCode],
    );

    await dbClient.query(
      `
      UPDATE users
      SET points = $1,
          tier_id = $2,
          updated_at = NOW()
      WHERE user_id = $3
      `,
      [nextPoints, nextTier, userId],
    );

    return {
      earned: pointsDelta,
      points: nextPoints,
      tierId: nextTier,
      skipped: false,
    };
  };

  if (client) return runner(client);
  return withTransaction(runner);
}

async function linkGuestHistoryToUser(client, userId, phone) {
  const cleanPhone = normalizePhone(phone);
  if (!userId || !cleanPhone) return { ordersLinked: 0, reservationsLinked: 0 };

  const orderRes = await client.query(
    "UPDATE orders SET user_id = $1 WHERE receiver_phone = $2 AND user_id IS NULL",
    [userId, cleanPhone],
  );

  const bookingRes = await client.query(
    "UPDATE reservations SET user_id = $1, updated_at = NOW() WHERE customer_phone = $2 AND user_id IS NULL",
    [userId, cleanPhone],
  );

  return {
    ordersLinked: orderRes.rowCount || 0,
    reservationsLinked: bookingRes.rowCount || 0,
  };
}

module.exports = {
  computeTierFromPoints,
  calculateEarnedPoints,
  earnPoints,
  linkGuestHistoryToUser,
};
