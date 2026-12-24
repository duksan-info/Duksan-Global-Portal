/* ==============================================================================
   DuksanBI_* 와 DuksanPortal_* 테이블 비교 (읽기 전용, 데이터를 변경하지 않습니다)

   - 65번 서버에서 DuksanBI 를 종료하기 전에 운영 DB(DUKSAN)에서 실행합니다.
   - 2026-12-15 복사 이후 BI 쪽에만 추가·수정된 데이터가 있는지 확인합니다.
   - 건수와 최종 수정일만 비교하므로, '차이 없음'이어도 중요한 테이블은 화면에서 한 번 더 확인하세요.
   ============================================================================== */
SET NOCOUNT ON;

DECLARE @copiedAt NVARCHAR(10) = N'2026-12-15';
DECLARE @sql NVARCHAR(MAX) = N'';

SELECT @sql = @sql
    + CASE WHEN @sql = N'' THEN N'' ELSE N' UNION ALL ' END
    + N'SELECT N''' + REPLACE(t.suffix, N'''', N'''''') + N''' AS suffix'
    + N', (SELECT COUNT_BIG(*) FROM dbo.' + QUOTENAME(t.biName) + N') AS biRows'
    + CASE WHEN t.portalId IS NULL
           THEN N', CAST(NULL AS BIGINT) AS portalRows'
           ELSE N', (SELECT COUNT_BIG(*) FROM dbo.' + QUOTENAME(t.portalName) + N') AS portalRows' END
    + CASE WHEN COL_LENGTH(N'dbo.' + QUOTENAME(t.biName), N'updatedAt') IS NULL
           THEN N', CAST(NULL AS DATETIME2) AS biUpdated'
           ELSE N', (SELECT CAST(MAX([updatedAt]) AS DATETIME2) FROM dbo.' + QUOTENAME(t.biName) + N') AS biUpdated' END
    + CASE WHEN t.portalId IS NULL OR COL_LENGTH(N'dbo.' + QUOTENAME(t.portalName), N'updatedAt') IS NULL
           THEN N', CAST(NULL AS DATETIME2) AS portalUpdated'
           ELSE N', (SELECT CAST(MAX([updatedAt]) AS DATETIME2) FROM dbo.' + QUOTENAME(t.portalName) + N') AS portalUpdated' END
FROM (
    SELECT
        b.name AS biName,
        STUFF(b.name, 1, LEN(N'DuksanBI_'), N'') AS suffix,
        N'DuksanPortal_' + STUFF(b.name, 1, LEN(N'DuksanBI_'), N'') AS portalName,
        OBJECT_ID(N'dbo.' + QUOTENAME(N'DuksanPortal_' + STUFF(b.name, 1, LEN(N'DuksanBI_'), N'')), N'U') AS portalId
    FROM sys.tables AS b
    WHERE b.schema_id = SCHEMA_ID(N'dbo') AND b.name LIKE N'DuksanBI[_]%'
) AS t;

IF @sql = N''
BEGIN
    PRINT N'DuksanBI_* 테이블이 없습니다. 접속한 DB가 DUKSAN 인지 확인하세요.';
    RETURN;
END;

SET @sql = N'
SELECT
    suffix        AS [테이블(접두사 제외)],
    biRows        AS [BI 건수],
    portalRows    AS [포탈 건수],
    biUpdated     AS [BI 최종수정],
    portalUpdated AS [포탈 최종수정],
    CASE
        WHEN portalRows IS NULL               THEN N''확인 필요: 포탈에 테이블 없음''
        WHEN biRows > portalRows              THEN N''확인 필요: BI 건수가 더 많음''
        WHEN biUpdated >= @copiedAt
             AND (portalUpdated IS NULL OR biUpdated > portalUpdated)
                                              THEN N''확인 필요: 복사 이후 BI에서 수정됨''
        ELSE N''차이 없음''
    END AS [결과]
FROM (' + @sql + N') AS x
ORDER BY CASE WHEN portalRows IS NULL OR biRows > portalRows OR biUpdated >= @copiedAt THEN 0 ELSE 1 END, suffix;';

EXEC sys.sp_executesql @sql, N'@copiedAt NVARCHAR(10)', @copiedAt = @copiedAt;
