#pragma once
#include <QByteArray>
#include <QString>
#include <sqlite3.h>

namespace folio {

class SqliteDb {
    sqlite3 *handle = nullptr;
    QString dbPath;
public:
    SqliteDb() = default;
    ~SqliteDb() noexcept;
    SqliteDb(SqliteDb &&other) noexcept;
    SqliteDb &operator=(SqliteDb &&other) noexcept;
    SqliteDb(const SqliteDb &) = delete;
    SqliteDb &operator=(const SqliteDb &) = delete;

    void open(const QString &filePath, bool walMode = true);
    void close() noexcept;
    bool isOpen() const { return handle != nullptr; }
    sqlite3 *raw() const { return handle; }
    QString path() const { return dbPath; }
    int changes() const;
    void exec(const char *sql);
    void exec(const QString &sql);
    QString lastError() const;
};

class SqliteStmt {
    sqlite3 *owner = nullptr;
    sqlite3_stmt *stmt = nullptr;
public:
    SqliteStmt() = default;
    SqliteStmt(SqliteDb &db, const char *sql);
    ~SqliteStmt() noexcept;
    SqliteStmt(SqliteStmt &&other) noexcept;
    SqliteStmt &operator=(SqliteStmt &&other) noexcept;
    SqliteStmt(const SqliteStmt &) = delete;
    SqliteStmt &operator=(const SqliteStmt &) = delete;

    void prepare(SqliteDb &db, const char *sql);
    void reset();
    void clearBindings();

    void bind(int idx, const QString &value);
    void bind(int idx, const char *utf8);
    void bind(int idx, const QByteArray &blob);
    void bind(int idx, qint64 value);
    void bind(int idx, int value);
    void bind(int idx, double value);
    void bindNull(int idx);

    bool step();
    void stepDone();

    bool isNull(int col) const;
    QString text(int col) const;
    QByteArray blob(int col) const;
    qint64 i64(int col) const;
    int i32(int col) const;
    double f64(int col) const;
};

class SqliteTxn {
    SqliteDb *db = nullptr;
    bool active = false;
public:
    explicit SqliteTxn(SqliteDb &database, bool immediate = true);
    ~SqliteTxn() noexcept;
    SqliteTxn(SqliteTxn &&other) noexcept;
    SqliteTxn &operator=(SqliteTxn &&other) noexcept;
    SqliteTxn(const SqliteTxn &) = delete;
    SqliteTxn &operator=(const SqliteTxn &) = delete;

    void commit();
    void rollback() noexcept;
};

}
