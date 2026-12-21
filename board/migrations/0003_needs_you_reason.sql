ALTER TABLE tasks ADD COLUMN needs_you_reason TEXT;

-- Recover existing reasons from the result that put the card in Needs you.
UPDATE tasks
SET needs_you_reason = (
    SELECT CASE json_extract(details, '$.outcome')
        WHEN 'failed' THEN NULLIF(TRIM(json_extract(details, '$.remarks')), '')
        WHEN 'red' THEN 'Retry limit reached'
    END
    FROM task_events
    WHERE task_id = tasks.id AND actor = 'harness' AND kind IN ('result', 'hold')
    ORDER BY at DESC, rowid DESC LIMIT 1
)
WHERE run_status = 'needs_you';
