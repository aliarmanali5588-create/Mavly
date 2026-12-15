async function one(sql: any, ...params: any[]) { const r = await db.query(sql, params); return r.rows[0] as any; }
