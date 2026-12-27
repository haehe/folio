#include "sqlite_db.h"
#include "vault.h"
#include <QDir>
#include <QFileInfo>
#include <stdexcept>

namespace folio {

static void checkRc(sqlite3 *db, int rc, const char *context) {
    if (rc == SQLITE_OK || rc == SQLITE_ROW || rc == SQLITE_DONE) return;
    const char *msg = db ? sqlite3_errmsg(db) : sqlite3_errstr(rc);
    throw std::runtime_error(QString("SQLite %1 失败 (%2): %3")
                                 .arg(QString::fromUtf8(context))
                                 .arg(rc)
                                 .arg(QString::fromUtf8(msg ? msg : "unknown"))
                                 .toStdString());
}

// --- SqliteDb ---
SqliteDb::~SqliteDb() noexcept { close(); }

SqliteDb::SqliteDb(SqliteDb &&other) noexcept
    : handle(other.handle), dbPath(std::move(other.dbPath)) {
    other.handle = nullptr;
}

SqliteDb &SqliteDb::operator=(SqliteDb &&other) noexcept {
    if (this != &other) {
        close();
        handle = other.handle;
        dbPath = std::move(other.dbPath);
        other.handle = nullptr;
    }
    return *this;
}

void SqliteDb::open(const QString &filePath, bool walMode) {
    close();
    const QFileInfo fi(filePath);
    if (!fi.dir().exists()) {
        require(fi.dir().mkpath("."), "无法创建数据库目录 " + fi.dir().absolutePath());
    }
    const QByteArray utf8Path = QDir::toNativeSeparators(filePath).toUtf8();
    sqlite3 *rawDb = nullptr;
    const int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX;
    const int rc = sqlite3_open_v2(utf8Path.constData(), &rawDb, flags, nullptr);
    if (rc != SQLITE_OK) {
        const QString err = rawDb ? QString::fromUtf8(sqlite3_errmsg(rawDb)) : QString::fromUtf8(sqlite3_errstr(rc));
        if (rawDb) sqlite3_close_v2(rawDb);
        throw std::runtime_error(("无法打开 SQLite 数据库 " + filePath + ": " + err).toStdString());
    }
    handle = rawDb;
    dbPath = filePath;
    exec("PRAGMA busy_timeout = 5000;");
    if (walMode) exec("PRAGMA journal_mode = WAL;");
    exec("PRAGMA synchronous = NORMAL;");
    exec("PRAGMA foreign_keys = ON;");
    exec("PRAGMA temp_store = MEMORY;");
    exec("PRAGMA cache_size = -16000;");
}

void SqliteDb::close() noexcept {
    if (handle) {
        sqlite3_close_v2(handle);
        handle = nullptr;
    }
    dbPath.clear();
}

int SqliteDb::changes() const {
    return handle ? sqlite3_changes(handle) : 0;
}

void SqliteDb::exec(const char *sql) {
    require(handle != nullptr, "SQLite 数据库未打开");
    char *errMsg = nullptr;
    const int rc = sqlite3_exec(handle, sql, nullptr, nullptr, &errMsg);
    if (rc != SQLITE_OK) {
        const QString msg = errMsg ? QString::fromUtf8(errMsg) : lastError();
        if (errMsg) sqlite3_free(errMsg);
        throw std::runtime_error(("SQLite exec 失败: " + msg).toStdString());
    }
}

void SqliteDb::exec(const QString &sql) {
    const QByteArray bytes = sql.toUtf8();
    exec(bytes.constData());
}

QString SqliteDb::lastError() const {
    return handle ? QString::fromUtf8(sqlite3_errmsg(handle)) : QStringLiteral("database closed");
}

// --- SqliteStmt ---
SqliteStmt::SqliteStmt(SqliteDb &db, const char *sql) {
    prepare(db, sql);
}

SqliteStmt::~SqliteStmt() noexcept {
    if (stmt) {
        sqlite3_finalize(stmt);
        stmt = nullptr;
    }
}

SqliteStmt::SqliteStmt(SqliteStmt &&other) noexcept
    : owner(other.owner), stmt(other.stmt) {
    other.owner = nullptr;
    other.stmt = nullptr;
}

SqliteStmt &SqliteStmt::operator=(SqliteStmt &&other) noexcept {
    if (this != &other) {
        if (stmt) sqlite3_finalize(stmt);
        owner = other.owner;
        stmt = other.stmt;
        other.owner = nullptr;
        other.stmt = nullptr;
    }
    return *this;
}

void SqliteStmt::prepare(SqliteDb &db, const char *sql) {
    if (stmt) {
        sqlite3_finalize(stmt);
        stmt = nullptr;
    }
    owner = db.raw();
    require(owner != nullptr, "SQLite 数据库未打开");
    const int rc = sqlite3_prepare_v2(owner, sql, -1, &stmt, nullptr);
    checkRc(owner, rc, "prepare");
}

void SqliteStmt::reset() {
    if (stmt) sqlite3_reset(stmt);
}

void SqliteStmt::clearBindings() {
    if (stmt) sqlite3_clear_bindings(stmt);
}

void SqliteStmt::bind(int idx, const QString &value) {
    const QByteArray utf8 = value.toUtf8();
    const int rc = sqlite3_bind_text(stmt, idx, utf8.constData(), int(utf8.size()), SQLITE_TRANSIENT);
    checkRc(owner, rc, "bind_text");
}

void SqliteStmt::bind(int idx, const char *utf8) {
    const int rc = sqlite3_bind_text(stmt, idx, utf8 ? utf8 : "", -1, SQLITE_TRANSIENT);
    checkRc(owner, rc, "bind_cstr");
}

void SqliteStmt::bind(int idx, const QByteArray &blob) {
    const int rc = sqlite3_bind_blob(stmt, idx, blob.constData(), int(blob.size()), SQLITE_TRANSIENT);
    checkRc(owner, rc, "bind_blob");
}

void SqliteStmt::bind(int idx, qint64 value) {
    const int rc = sqlite3_bind_int64(stmt, idx, static_cast<sqlite3_int64>(value));
    checkRc(owner, rc, "bind_int64");
}

void SqliteStmt::bind(int idx, int value) {
    const int rc = sqlite3_bind_int(stmt, idx, value);
    checkRc(owner, rc, "bind_int");
}

void SqliteStmt::bind(int idx, double value) {
    const int rc = sqlite3_bind_double(stmt, idx, value);
    checkRc(owner, rc, "bind_double");
}

void SqliteStmt::bindNull(int idx) {
    const int rc = sqlite3_bind_null(stmt, idx);
    checkRc(owner, rc, "bind_null");
}

bool SqliteStmt::step() {
    const int rc = sqlite3_step(stmt);
    if (rc == SQLITE_ROW) return true;
    if (rc == SQLITE_DONE) return false;
    checkRc(owner, rc, "step");
    return false;
}

void SqliteStmt::stepDone() {
    while (step()) {}
}

bool SqliteStmt::isNull(int col) const {
    return sqlite3_column_type(stmt, col) == SQLITE_NULL;
}

QString SqliteStmt::text(int col) const {
    const auto *raw = sqlite3_column_text(stmt, col);
    if (!raw) return {};
    const int len = sqlite3_column_bytes(stmt, col);
    return QString::fromUtf8(reinterpret_cast<const char *>(raw), len);
}

QByteArray SqliteStmt::blob(int col) const {
    const auto *raw = sqlite3_column_blob(stmt, col);
    if (!raw) return {};
    const int len = sqlite3_column_bytes(stmt, col);
    return QByteArray(reinterpret_cast<const char *>(raw), len);
}

qint64 SqliteStmt::i64(int col) const {
    return static_cast<qint64>(sqlite3_column_int64(stmt, col));
}

int SqliteStmt::i32(int col) const {
    return sqlite3_column_int(stmt, col);
}

double SqliteStmt::f64(int col) const {
    return sqlite3_column_double(stmt, col);
}

// --- SqliteTxn ---
SqliteTxn::SqliteTxn(SqliteDb &database, bool immediate) : db(&database) {
    db->exec(immediate ? "BEGIN IMMEDIATE;" : "BEGIN;");
    active = true;
}

SqliteTxn::~SqliteTxn() noexcept {
    rollback();
}

SqliteTxn::SqliteTxn(SqliteTxn &&other) noexcept : db(other.db), active(other.active) {
    other.db = nullptr;
    other.active = false;
}

SqliteTxn &SqliteTxn::operator=(SqliteTxn &&other) noexcept {
    if (this != &other) {
        rollback();
        db = other.db;
        active = other.active;
        other.db = nullptr;
        other.active = false;
    }
    return *this;
}

void SqliteTxn::commit() {
    if (!active || !db) return;
    db->exec("COMMIT;");
    active = false;
}

void SqliteTxn::rollback() noexcept {
    if (!active || !db || !db->isOpen()) return;
    sqlite3_exec(db->raw(), "ROLLBACK;", nullptr, nullptr, nullptr);
    active = false;
}

}
