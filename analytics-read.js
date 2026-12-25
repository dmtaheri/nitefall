'use strict';
const {dayKey}=require('./analytics');
async function readAnalytics(pool,days,now=Date.now()){
    if(![7,30].includes(days))throw Object.assign(Error('Choose 7 or 30 days.'),{status:400});
    const end=dayKey(now),params=[end,days];
    const result=await pool.query(`
      WITH dates AS (
        SELECT ($1::date-i)::date AS day FROM generate_series(0,$2::int-1) AS g(i)
      ), presence AS (
        SELECT p.day,count(*)::int AS visitors,
        count(*) FILTER (WHERE extract(isodow FROM p.day)=5 AND EXISTS
           (SELECT 1 FROM nitefall.analytics_presence prior WHERE prior.session_id=p.session_id AND prior.day=p.day-7))::int AS friday_returns
        FROM nitefall.analytics_presence p JOIN dates d ON d.day=p.day GROUP BY p.day
      ), reports AS (
        SELECT (created_at AT TIME ZONE 'America/New_York')::date AS day,count(id)::int AS reports
        FROM nitefall.reports WHERE created_at >= (($1::date-($2::int-1))::timestamp AT TIME ZONE 'America/New_York')
        GROUP BY 1
      ), bans AS (
        SELECT (created_at AT TIME ZONE 'America/New_York')::date AS day,count(id)::int AS bans
        FROM nitefall.moderation_actions WHERE action='ban' AND created_at >= (($1::date-($2::int-1))::timestamp AT TIME ZONE 'America/New_York')
        GROUP BY 1
      )
      SELECT to_char(d.day,'YYYY-MM-DD') AS day,(a.day IS NOT NULL) AS recorded,
        coalesce(p.visitors,0) AS visitors,coalesce(p.friday_returns,0) AS friday_returns,
        a.peak_online,a.matched_searches,a.abandoned_searches,a.wait_ms,a.matches,a.ended_matches,a.match_ms,
        coalesce(r.reports,0) AS reports,coalesce(b.bans,0) AS bans
      FROM dates d LEFT JOIN nitefall.analytics_daily a ON a.day=d.day
      LEFT JOIN presence p ON p.day=d.day LEFT JOIN reports r ON r.day=d.day LEFT JOIN bans b ON b.day=d.day ORDER BY d.day`,params);
    const [visits,regions,devices]=await Promise.all([
        pool.query(`SELECT count(DISTINCT session_id)::int AS unique_sessions,
        count(DISTINCT session_id) FILTER (WHERE day>=($1::date-6))::int AS weekly_sessions,
        count(DISTINCT session_id) FILTER (WHERE day=$1::date)::int AS today_sessions
        FROM nitefall.analytics_presence WHERE day BETWEEN $1::date-($2::int-1) AND $1::date`,params),
        pool.query(`SELECT region,sum(searches)::bigint AS searches FROM nitefall.analytics_regions
        WHERE day BETWEEN $1::date-($2::int-1) AND $1::date GROUP BY region ORDER BY 2 DESC,region LIMIT 12`,params),
        pool.query(`SELECT device,count(*)::int AS session_days FROM nitefall.analytics_presence
        WHERE day BETWEEN $1::date-($2::int-1) AND $1::date GROUP BY device ORDER BY 2 DESC`,params)
    ]);
    const sum=k=>result.rows.reduce((n,r)=>n+Number(r[k]||0),0);
    const matchingDays=result.rows.filter(r=>r.recorded);
    const coveredMatches=sum('matches');
    const rate=k=>coveredMatches?Math.round(1000*matchingDays.reduce((n,r)=>n+Number(r[k]||0),0)/coveredMatches)/10:null;
    const matched=sum('matched_searches'),abandoned=sum('abandoned_searches'),ended=sum('ended_matches');
    return {days,end,timestamp:new Date(now).toISOString(),summary:{...visits.rows[0],
        peak:Math.max(0,...result.rows.map(r=>Number(r.peak_online||0))),matches:sum('matches'),
        matched,abandoned,success:matched+abandoned?Math.round(100*matched/(matched+abandoned)):null,
        wait_seconds:matched?Math.round(sum('wait_ms')/matched/1000):null,
        duration_seconds:ended?Math.round(sum('match_ms')/ended/1000):null,
        ended,friday_returns:sum('friday_returns'),reports:sum('reports'),bans:sum('bans'),
        reports_per_100:rate('reports'),bans_per_100:rate('bans'),
        recorded_days:result.rows.filter(r=>r.recorded).length},
        daily:result.rows.map(({day,recorded,visitors,peak_online,matches,friday_returns,reports,bans})=>({day,recorded,visitors,peak_online,matches,friday_returns,reports,bans})),
        regions:regions.rows,devices:devices.rows};
}
module.exports={readAnalytics};
