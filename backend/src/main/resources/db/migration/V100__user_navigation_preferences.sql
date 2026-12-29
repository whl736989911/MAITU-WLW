CREATE TABLE user_navigation_preferences (
    user_id VARCHAR(64) PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
    preferences_json TEXT NOT NULL
);
