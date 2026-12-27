#include "vault.h"
#include "bundle_reader.h"
#include "lease.h"
#include "atomicfile.h"
#include <QCryptographicHash>
#include <QDateTime>
#include <QJsonDocument>
#include <QSysInfo>
#include <QCoreApplication>
#include <QThread>
#include <QRegularExpression>
#include <QUuid>
#include <QTemporaryDir>
#include <QSettings>
#include <QSaveFile>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>
#ifdef Q_OS_WIN
#include <windows.h>
#endif

namespace folio {
static const QString v1IndexKey = ".chenxi/index.json";
static const QString v2ManifestKey = ".chenxi/manifest.json";
static const QString v2StudyKey = ".chenxi/study.json";
static const QString pendingKey = ".chenxi/.pending.json";

QString now() { return QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs); }
QString uid(QString prefix) { return prefix + QUuid::createUuid().toString(QUuid::WithoutBraces); }
void require(bool ok, const QString &message) {
    if (!ok) throw std::runtime_error(message.toStdString());
}
static bool plain(const QFileInfo &info) { return !info.isSymLink() && !info.isJunction(); }

static QByteArray readUtf8(const QString &file) {
    QFile f(file);
    require(plain(QFileInfo(f)) && f.open(QIODevice::ReadOnly), "无法读取 " + file);
    auto data = f.readAll();
    require(f.error() == QFile::NoError && data.isValidUtf8() && !data.contains('\0'), "无效 UTF-8 " + file);
    return data;
}

static void replaceDurable(const QString &file, const QByteArray &bytes) {
    QFileInfo(file).dir().mkpath(".");
    for (int attempt = 0; attempt < 5; attempt++) {
        require(plain(QFileInfo(file)), "不能写入链接 " + file);
        detail::AtomicFile f(file);
        if (f.open(QIODevice::WriteOnly) && f.write(bytes) == bytes.size() && detail::publish(f)) return;
        if (attempt == 4) require(false, "无法写入 " + file + " " + f.errorString());
        QThread::msleep(30);
    }
}

static void replaceFast(const QString &file, const QByteArray &bytes) {
    QFileInfo(file).dir().mkpath(".");
    for (int attempt = 0; attempt < 5; attempt++) {
        require(plain(QFileInfo(file)), "不能写入链接 " + file);
        QSaveFile f(file);
        f.setDirectWriteFallback(false);
        if (f.open(QIODevice::WriteOnly) && f.write(bytes) == bytes.size() && f.commit()) return;
        if (attempt == 4) require(false, "无法写入 " + file + " " + f.errorString());
        QThread::msleep(25);
    }
}

static QByteArray sha256Raw(const QByteArray &data) {
    return QCryptographicHash::hash(data, QCryptographicHash::Sha256);
}
static QString digest(const QByteArray &data) {
    return QString::fromLatin1(sha256Raw(data).toHex());
}
static QByteArray fileHash(const QString &path) {
    QFile f(path);
    QCryptographicHash hash(QCryptographicHash::Sha256);
    require(plain(QFileInfo(path)) && f.open(QIODevice::ReadOnly) && hash.addData(&f) &&
            f.error() == QFileDevice::NoError && f.pos() == f.size(), "无法校验文件 " + path);
    return hash.result();
}

static FileStamp computeStamp(const QString &fullPath, bool withHash, const QByteArray *knownBytes = nullptr) {
    QFileInfo info(fullPath);
    info.refresh();
    FileStamp st;
    if (!info.exists() || !info.isFile()) return st;
    st.mtimeMs = info.lastModified().toMSecsSinceEpoch();
    st.size = info.size();
    if (knownBytes) {
        st.sha256 = sha256Raw(*knownBytes);
    } else if (withHash) {
        st.sha256 = fileHash(fullPath);
    }
    return st;
}

static void checkDirs(const QDir &dir, bool recovering = false) {
    require(plain(QFileInfo(dir.absolutePath())), "请使用普通文件夹");
    for (QString key : {"documents", "concepts", "assets", ".chenxi"}) {
        QFileInfo info(dir.filePath(key));
        require(plain(info) && info.isDir(), "缺少目录或目录为链接 " + key);
    }
    require(recovering || !dir.exists(pendingKey), "存在未完成的事务，请重新载入副本。");
}

static void writable(const QDir &dir, bool recovering = false) {
    checkDirs(dir, recovering);
    require(readUtf8(dir.filePath(".chenxi/native-sample")) == "FolioNative-1\n", "只能在独立原生库或已校验副本中写入");
}

static bool validName(const QString &name) {
    static const QRegularExpression bad(R"([<>:"/\\|?*\x00-\x1f]|[. ]$|^(?:CON|AUX|PRN|NUL|LPT[0-9]|COM[0-9])(?:\.|$))",
                                        QRegularExpression::CaseInsensitiveOption);
    return name.size() > 3 && name.size() <= 220 && !name.startsWith('.') && !name.contains(bad);
}

static bool validKey(QString key, bool asset = false) {
    if (!asset && (key == v1IndexKey || key == v2ManifestKey || key == v2StudyKey)) return true;
    auto pieces = key.split('/');
    if (!asset && pieces.size() == 3 && pieces[0] == ".chenxi") {
        if (pieces[1] == "docs") return validName(pieces[2]) && pieces[2].endsWith(".json", Qt::CaseInsensitive);
        if (pieces[1] == "history") return validName(pieces[2]) && pieces[2].endsWith(".jsonl", Qt::CaseInsensitive);
        return false;
    }
    if (pieces.size() != 2) return false;
    if (asset ? (pieces.first() != "assets") : (pieces.first() != "documents" && pieces.first() != "concepts"))
        return false;
    auto name = pieces.last();
    static const QRegularExpression ext(R"(\.(?:pdf|png|jpe?g|webp|gif|avif|bmp|svg)$)", QRegularExpression::CaseInsensitiveOption);
    return validName(name) && (asset ? name.contains(ext) : name.endsWith(".md", Qt::CaseInsensitive));
}

static void reclaim(const QDir &meta) {
#ifdef Q_OS_WIN
    QDir lock(meta.filePath(".write-lock"));
    if (!lock.exists() || !plain(QFileInfo(lock.path()))) return;
    auto files = lock.entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System);
    if (files.isEmpty()) { meta.rmdir(".write-lock"); return; }
    if (files.size() != 1 || !files.first().isFile() || !plain(files.first())) return;
    auto name = files.first().fileName();
    if (!name.contains(QRegularExpression("^[a-f0-9-]{36}\\.json$"))) return;
    auto path = QDir::toNativeSeparators(files.first().absoluteFilePath());
    HANDLE marker = CreateFileW(reinterpret_cast<LPCWSTR>(path.utf16()), GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (marker == INVALID_HANDLE_VALUE) return;
    char bytes[4096]; DWORD count = 0;
    const auto ok = ReadFile(marker, bytes, sizeof(bytes), &count, nullptr);
    CloseHandle(marker);
    if (!ok || count == 0 || count >= sizeof(bytes)) return;
    const auto data = QJsonDocument::fromJson(QByteArray::fromRawData(bytes, count)).object();
    if (data["host"].toString().compare(QSysInfo::machineHostName(), Qt::CaseInsensitive) != 0) return;
    int id = data["pid"].toInt();
    if (id <= 0) return;
    auto handle = OpenProcess(SYNCHRONIZE, FALSE, DWORD(id));
    bool gone = handle ? WaitForSingleObject(handle, 0) == WAIT_OBJECT_0 : GetLastError() == ERROR_INVALID_PARAMETER;
    if (handle) CloseHandle(handle);
    if (gone && lock.remove(name)) meta.rmdir(".write-lock");
#else
    Q_UNUSED(meta);
#endif
}

using detail::Lease;
detail::Lease::Lease(QDir root) : dir(root.filePath(".chenxi")), owner(uid("") + ".json") {
    reclaim(dir);
    QString temp = ".lease-" + owner;
    require(dir.mkdir(temp), "无法建立写锁");
    try {
        Json data{{"host", QSysInfo::machineHostName()}, {"pid", QCoreApplication::applicationPid()}};
        // Lock marker uses fast atomic replace (no unnecessary fsync on transient lock file).
        replaceFast(dir.filePath(temp + "/" + owner), QJsonDocument(data).toJson(QJsonDocument::Compact));
        for (int attempt = 0; !dir.rename(temp, ".write-lock"); ++attempt) {
            require(attempt < 8, "写锁忙，请稍后重试");
            QThread::msleep(30);
            if (attempt % 3 == 2) reclaim(dir);
        }
    } catch (...) {
        dir.remove(temp + "/" + owner);
        dir.rmdir(temp);
        throw;
    }
}

detail::Lease::~Lease() {
    const QString marker = ".write-lock/" + owner;
    for (int attempt = 0; attempt <= 8; ++attempt) {
        if (attempt) QThread::msleep(30);
        if (dir.remove(marker) || !dir.exists(marker)) {
            dir.rmdir(".write-lock");
            return;
        }
    }
    qWarning("Folio writer marker still in use after release retries");
}

static QString folded(const QString &key) { return key.normalized(QString::NormalizationForm_C).toCaseFolded(); }

static QByteArray blankIndex() {
    return QJsonDocument(Json{
        {"version", 1}, {"order", QJsonArray{}}, {"documents", Json{}}, {"placements", Json{}},
        {"segments", Json{}}, {"links", QJsonArray{}}, {"history", QJsonArray{}}
    }).toJson(QJsonDocument::Compact);
}

static QByteArray blankManifest() {
    return QJsonDocument(Json{
        {"schemaVersion", 2}, {"order", QJsonArray{}}, {"workspaces", QJsonArray{}}
    }).toJson(QJsonDocument::Compact);
}

// --- Shared persistence state & background serial worker ---
struct PersistState {
    std::mutex mutex;
    QMap<QString, FileStamp> knownFiles;
    QSet<QString> flushedHistoryIds;
    QList<QString> flushedHistoryRing;

    bool markHistoryFlushed(const QString &id) {
        if (id.isEmpty()) return true;
        if (flushedHistoryIds.contains(id)) return false;
        flushedHistoryIds.insert(id);
        flushedHistoryRing.append(id);
        if (flushedHistoryRing.size() > 4096) {
            const auto oldest = flushedHistoryRing.takeFirst();
            flushedHistoryIds.remove(oldest);
        }
        return true;
    }
};

class PersistWorker {
    struct Task {
        SaveBatch batch;
        std::function<void(quint64, QString)> onDone;
    };
    std::function<void(const SaveBatch &)> runner;
    std::mutex mtx;
    std::condition_variable cv;
    std::condition_variable doneCv;
    std::deque<Task> queue;
    bool stopping = false;
    bool busy = false;
    quint64 nextSeq = 1;
    QString lastError;
    std::thread thread;

    void loop() {
        for (;;) {
            Task task;
            {
                std::unique_lock<std::mutex> lk(mtx);
                cv.wait(lk, [&] { return stopping || !queue.empty(); });
                if (stopping && queue.empty()) return;
                task = std::move(queue.front());
                queue.pop_front();
                busy = true;
            }
            QString err;
            try {
                runner(task.batch);
            } catch (const std::exception &e) {
                err = QString::fromUtf8(e.what());
            } catch (...) {
                err = QStringLiteral("后台写入发生未知错误");
            }
            {
                std::lock_guard<std::mutex> lk(mtx);
                if (!err.isEmpty()) lastError = err;
                busy = false;
                if (queue.empty()) doneCv.notify_all();
            }
            if (task.onDone) task.onDone(task.batch.seq, err);
        }
    }

public:
    explicit PersistWorker(std::function<void(const SaveBatch &)> fn) : runner(std::move(fn)) {
        thread = std::thread([this] { loop(); });
    }
    ~PersistWorker() {
        {
            std::lock_guard<std::mutex> lk(mtx);
            stopping = true;
            cv.notify_all();
        }
        if (thread.joinable()) thread.join();
    }
    quint64 enqueue(SaveBatch batch, std::function<void(quint64, QString)> onDone) {
        std::lock_guard<std::mutex> lk(mtx);
        batch.seq = nextSeq++;
        // Coalesce consecutive writes to the exact same path while preserving removals and history appends.
        if (!queue.empty() && queue.back().batch.removals.isEmpty() && batch.removals.isEmpty()) {
            auto &tail = queue.back();
            bool safeMerge = true;
            for (const auto &k : batch.writes.keys()) {
                if (!tail.batch.writes.contains(k)) { safeMerge = false; break; }
            }
            if (safeMerge && batch.writes.size() <= tail.batch.writes.size()) {
                for (auto it = batch.writes.cbegin(); it != batch.writes.cend(); ++it) {
                    tail.batch.writes[it.key()] = it.value();
                }
                for (auto hi = batch.historyAppends.cbegin(); hi != batch.historyAppends.cend(); ++hi) {
                    tail.batch.historyAppends[hi.key()].append(hi.value());
                }
                tail.batch.seq = batch.seq;
                if (onDone) tail.onDone = std::move(onDone);
                cv.notify_one();
                return batch.seq;
            }
        }
        queue.push_back(Task{std::move(batch), std::move(onDone)});
        cv.notify_one();
        return queue.back().batch.seq;
    }
    bool flush(QString *errorOut) {
        std::unique_lock<std::mutex> lk(mtx);
        doneCv.wait(lk, [&] { return queue.empty() && !busy; });
        const auto err = lastError;
        lastError.clear();
        if (errorOut) *errorOut = err;
        return err.isEmpty();
    }
    bool hasPending() {
        std::lock_guard<std::mutex> lk(mtx);
        return !queue.empty() || busy;
    }
};

Vault::Vault(QString path) : root(path), state(std::make_shared<PersistState>()) {}
Vault::~Vault() {
    if (worker) {
        QString ignored;
        worker->flush(&ignored);
        worker.reset();
    }
}
Vault::Vault(Vault &&other) noexcept = default;
Vault &Vault::operator=(Vault &&other) noexcept {
    if (this != &other) {
        if (worker) {
            QString ignored;
            worker->flush(&ignored);
            worker.reset();
        }
        root = std::move(other.root);
        state = std::move(other.state);
        worker = std::move(other.worker);
        v2Format = other.v2Format;
        recoveryInfo = std::move(other.recoveryInfo);
    }
    return *this;
}

void Vault::ensureWorker() {
    if (!worker) {
        worker = std::make_unique<PersistWorker>([this](const SaveBatch &b) {
            executeBatch(b);
        });
    }
}

void Vault::ensureGitIgnore() const {
    const QString path = root.filePath(".chenxi/.gitignore");
    const QByteArray required =
        "# Managed by Tessera / Folio (Layer 2 & Layer 3 local databases & backups)\n"
        "local/\n"
        "*.db\n"
        "*.db-wal\n"
        "*.db-shm\n"
        "index.json.bak.*\n"
        ".write-lock/\n"
        ".pending.json\n"
        ".conflict-*.json\n"
        "native-draft*.json*\n";
    if (QFileInfo::exists(path)) {
        QFile f(path);
        if (f.open(QIODevice::ReadOnly)) {
            const auto existing = f.readAll();
            f.close();
            if (existing.contains("local/") && existing.contains("*.db-wal") && existing.contains("*.db-shm"))
                return;
        }
    }
    replaceFast(path, required);
}

static bool transient(const QDir &root, const QFileInfo &info) {
    const auto relative = root.relativeFilePath(info.absoluteFilePath());
    if (relative == ".chenxi/local" || relative.startsWith(".chenxi/local/")) return true;
    static const QRegularExpression lock(R"(^\.chenxi/native-draft(?:-[0-9a-f-]{36})?\.json\.(?:owner|lock)$)");
    return relative == ".chenxi/native-sample" || relative.contains(lock);
}

namespace detail { void finishCreate(const QString &from, const QString &to); }

void Vault::copy(const QString &from, const QString &to) {
    QDir src(from), dest(to);
    checkDirs(src);
    require(!src.exists(".chenxi/.write-lock") && !dest.exists(), "来源忙或目标已存在");
    require(!dest.dirName().isEmpty() && QFileInfo(to).dir().exists(), "请选择已有父目录下的新目录");
    auto resolved = QFileInfo(to).dir().canonicalPath() + "/" + dest.dirName();
    auto prefix = src.canonicalPath() + "/";
    require(!resolved.startsWith(prefix, Qt::CaseInsensitive), "副本必须位于库外");
    require(!QDir::cleanPath(dest.absolutePath()).startsWith(prefix, Qt::CaseInsensitive), "副本必须位于库外");
    QMap<QString, QByteArray> copied;
    QSet<QString> folders;
    auto clone = [&copied, &src, &folders](auto &&self, QDir in, QDir out) -> void {
        require(plain(QFileInfo(in.path())) && in.isReadable() && out.mkpath(".") && plain(QFileInfo(out.path())),
                "无法读取来源或创建副本");
        folders.insert(in.absolutePath());
        for (const auto &entry : in.entryInfoList(QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot)) {
            if (transient(src, entry)) continue;
            require(plain(entry), "库中存在链接，停止复制");
            auto path = out.filePath(entry.fileName());
            if (entry.isDir()) self(self, QDir(entry.absoluteFilePath()), QDir(path));
            else {
                require(entry.isFile() && QFile::copy(entry.absoluteFilePath(), path) && QFileInfo(path).size() == entry.size(),
                        "附件复制失败 " + entry.fileName());
                copied[entry.absoluteFilePath()] = fileHash(path);
            }
        }
    };
    QTemporaryDir temp(QFileInfo(to).dir().filePath(".folio-copy-XXXXXX"));
    require(temp.isValid(), "无法创建临时副本");
    QDir stage(temp.path());
    clone(clone, src, stage);
    auto verify = [&](auto &&self, QDir in) -> void {
        require(folders.remove(in.absolutePath()) && in.isReadable() && plain(QFileInfo(in.path())), "复制期间来源目录改变");
        for (const auto &entry : in.entryInfoList(QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot)) {
            if (transient(src, entry)) continue;
            require(plain(entry), "来源出现链接，停止复制");
            if (entry.isDir()) self(self, QDir(entry.absoluteFilePath()));
            else require(entry.isFile() && copied.take(entry.absoluteFilePath()) == fileHash(entry.absoluteFilePath()),
                         "复制期间来源发生变化");
        }
    };
    verify(verify, src);
    require(folders.isEmpty() && copied.isEmpty(), "复制期间来源文件被移除");
    checkDirs(src);
    require(!src.exists(".chenxi/.write-lock"), "来源正在修改");
    if (!stage.exists(v2ManifestKey) && !stage.exists(v1IndexKey)) {
        require(!src.exists(".chenxi/native-sample"), "原生副本索引已丢失，未生成空白索引");
        replaceDurable(stage.filePath(v2ManifestKey), blankManifest());
    }
    replaceDurable(stage.filePath(".chenxi/native-sample"), "FolioNative-1\n");
    Vault(stage.path()).load();
    detail::finishCreate(stage.absolutePath(), dest.absolutePath());
    temp.setAutoRemove(false);
}

void Vault::recover() {
    writable(root, true);
    if (!root.exists(pendingKey)) return;
    auto path = root.filePath(pendingKey);
    const auto rawJournal = readUtf8(path);
    const auto journal = QJsonDocument::fromJson(rawJournal).array();
    require(!journal.isEmpty(), "保存日志损坏，未改动副本");
    const QString sealKey = "nativeTransactionSha256";
    QJsonArray payload;
    bool sealed = false;
    for (const auto &value : journal) {
        auto item = value.toObject();
        sealed |= item.contains(sealKey);
        item.remove(sealKey);
        payload.append(item);
    }
    if (sealed) {
        const auto expected = digest(QJsonDocument(payload).toJson(QJsonDocument::Compact));
        for (const auto &value : journal)
            require(value.toObject().value(sealKey) == expected, "保存事务不完整或内容已损坏，已保留日志和原件");
    }
    struct Step { QString path, key; QByteArray before, after; bool existed, exists; };
    QList<Step> steps;
    QSet<QString> seen;
    bool conflict = false;
    for (const auto &value : journal) {
        auto entry = value.toObject();
        auto key = entry["key"].toString();
        require(validKey(key) && !seen.contains(folded(key)), "日志含非法或重复路径");
        seen.insert(folded(key));
        auto old = entry["previous"], hash = entry["before"], next = entry["after"];
        require((old.isNull() && hash.isNull()) || (old.isString() && hash.isString() && digest(old.toString().toUtf8()) == hash.toString()),
                "日志原始版本校验失败");
        require((next.isNull() && key != v1IndexKey && key != v2ManifestKey) || next.isString(), "日志目标版本无效");
        Step s{root.filePath(key), key, old.toString().toUtf8(), next.toString().toUtf8(), !old.isNull(), !next.isNull()};
        require(plain(QFileInfo(s.path)), "日志路径包含链接");
        const bool present = QFileInfo::exists(s.path);
        const auto bytes = present ? readUtf8(s.path) : QByteArray();
        if (!(present == s.existed && bytes == s.before) && !(present == s.exists && bytes == s.after)) conflict = true;
        steps.append(s);
    }
    if (!conflict) {
        const bool isV2 = root.exists(v2ManifestKey) || seen.contains(folded(v2ManifestKey));
        Files proposed = isV2 ? readFilesV2(true) : readFilesV1(true);
        for (const auto &s : steps) {
            if (s.exists) proposed[s.key] = s.after;
            else proposed.remove(s.key);
        }
        if (proposed.contains(v2ManifestKey)) Library::decodeV2(proposed);
        else if (proposed.contains(v1IndexKey)) Library::decodeV1(proposed);
    }
    for (const auto &s : steps) {
        const bool exists = QFileInfo::exists(s.path);
        auto current = exists ? readUtf8(s.path) : QByteArray();
        if (exists != (conflict ? s.exists : s.existed) || current != (conflict ? s.after : s.before)) {
            if (!conflict) require(exists == s.exists && current == s.after, "恢复期间文件再次改变");
            continue;
        }
        if (conflict ? s.existed : s.exists) replaceDurable(s.path, conflict ? s.before : s.after);
        else if (exists) require(QFile::remove(s.path), "恢复时无法移除未完成的文档");
    }
    require(readUtf8(path) == rawJournal, "恢复期间事务日志已变化");
    if (conflict) {
        const auto key = ".chenxi/.conflict-" + uid("") + ".json";
        require(QFile::rename(path, root.filePath(key)), "保存冲突日志失败");
        recoveryInfo = "已保留外部编辑，未完成的改动可在 " + key + " 中查看";
    } else {
        require(root.remove(pendingKey), "无法结束恢复事务");
        recoveryInfo = "已从保存日志恢复未完成的写入";
    }
}

Files Vault::readFilesV1(bool recovering) const {
    writable(root, recovering);
    Files files;
    QSet<QString> used;
    for (QString folder : {"documents", "concepts"}) {
        QDir dir(root.filePath(folder));
        for (const auto &entry : dir.entryInfoList({"*.md"}, QDir::Files | QDir::Hidden | QDir::System)) {
            const auto key = folder + "/" + entry.fileName();
            require(validKey(key) && entry.isFile() && !used.contains(folded(key)), "非法文档名或重复路径 " + key);
            used.insert(folded(key));
            files[key] = readUtf8(entry.absoluteFilePath());
        }
    }
    files[v1IndexKey] = readUtf8(root.filePath(v1IndexKey));
    return files;
}

Files Vault::readFilesV2(bool recovering) const {
    writable(root, recovering);
    Files files;
    QSet<QString> used;
    for (QString folder : {"documents", "concepts"}) {
        QDir dir(root.filePath(folder));
        for (const auto &entry : dir.entryInfoList({"*.md"}, QDir::Files | QDir::Hidden | QDir::System)) {
            const auto key = folder + "/" + entry.fileName();
            require(validKey(key) && entry.isFile() && !used.contains(folded(key)), "非法文档名或重复路径 " + key);
            used.insert(folded(key));
            files[key] = readUtf8(entry.absoluteFilePath());
        }
    }
    if (root.exists(v2ManifestKey)) files[v2ManifestKey] = readUtf8(root.filePath(v2ManifestKey));
    if (root.exists(v2StudyKey)) files[v2StudyKey] = readUtf8(root.filePath(v2StudyKey));
    QDir docsMeta(root.filePath(".chenxi/docs"));
    if (docsMeta.exists()) {
        require(plain(QFileInfo(docsMeta.path())), "元数据目录为链接");
        for (const auto &entry : docsMeta.entryInfoList({"*.json"}, QDir::Files | QDir::Hidden | QDir::System)) {
            const auto key = ".chenxi/docs/" + entry.fileName();
            require(validKey(key) && entry.isFile() && !used.contains(folded(key)), "非法元数据文件 " + key);
            used.insert(folded(key));
            files[key] = readUtf8(entry.absoluteFilePath());
        }
    }
    return files;
}

static QSet<QString> requiredAssets(const Library &lib) {
    QSet<QString> paths;
    auto direct = [&](QString key) {
        key = key.trimmed();
        if (key.startsWith("../assets/")) key.remove(0, 3);
        if (key.startsWith("./assets/")) key.remove(0, 2);
        if (key.startsWith("assets/")) paths.insert(key);
    };
    auto text = [&](const QString &content) {
        static const QRegularExpression links(R"(\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+)))");
        auto found = links.globalMatch(content);
        while (found.hasNext()) {
            auto m = found.next();
            direct((m.captured(1) + m.captured(2)).section(QRegularExpression("[?#]"), 0, 0));
        }
    };
    for (const auto &sp : std::as_const(lib.docSlices)) {
        text(sp->doc.header.section('\n', 1));
        direct(sp->docMeta["pdfSource"].toObject()["path"].toString());
        for (const auto &p : std::as_const(sp->parts)) {
            text(p.body);
            text(p.context());
            direct(sp->segments.value(p.segment)["source"].toObject()["path"].toString());
        }
        for (const auto &fa : std::as_const(sp->formulas)) {
            if (!lib.owners.contains(fa["cardId"].toString())) continue;
            direct(fa["cropAsset"].toString());
            direct(fa["source"].toObject()["pdfPath"].toString());
        }
    }
    for (const auto &v : lib.study->flashcards) {
        const auto obj = v.toObject();
        for (QString k : {"front", "hint", "back"}) text(obj[k].toString());
    }
    return paths;
}

bool Vault::migrateV1ToV2() {
    if (root.exists(v2ManifestKey) || !root.exists(v1IndexKey)) return false;
    const auto v1Files = readFilesV1(true);
    const auto oldIndexBytes = v1Files.value(v1IndexKey);
    const auto oldIndexHash = sha256Raw(oldIndexBytes);
    const auto oldIndexObj = QJsonDocument::fromJson(oldIndexBytes).object();

    // 1. Atomic backup with SHA-256 verification before touching anything.
    const auto stamp = QDateTime::currentDateTimeUtc().toString("yyyyMMdd-HHmmss");
    QString backupRel = ".chenxi/index.json.bak." + stamp;
    for (int n = 2; root.exists(backupRel); ++n) {
        backupRel = ".chenxi/index.json.bak." + stamp + "-" + QString::number(n);
    }
    const auto backupPath = root.filePath(backupRel);
    replaceDurable(backupPath, oldIndexBytes);
    require(fileHash(backupPath) == oldIndexHash, "旧索引备份校验失败，已中止迁移");

    // 2. Decode v1 and encode v2 shards.
    auto lib = Library::decodeV1(v1Files);
    const auto v2Files = lib.encode();
    require(root.mkpath(".chenxi/docs") && root.mkpath(".chenxi/history"), "无法创建分片目录");

    // 3. Write v2 metadata shards (manifest, study, docs/<docId>.json).
    for (auto it = v2Files.cbegin(); it != v2Files.cend(); ++it) {
        if (!it.key().startsWith(".chenxi/")) continue;
        replaceDurable(root.filePath(it.key()), it.value());
    }

    // 4. Write per-doc compact history jsonl files.
    for (auto hi = lib.pendingHistory.cbegin(); hi != lib.pendingHistory.cend(); ++hi) {
        QByteArray buf;
        for (const auto &entry : hi.value()) {
            buf.append(QJsonDocument(entry).toJson(QJsonDocument::Compact));
            buf.append('\n');
        }
        const auto hPath = root.filePath(".chenxi/history/" + hi.key() + ".jsonl");
        if (!buf.isEmpty()) replaceDurable(hPath, buf);
    }
    lib.clearPendingHistory();
    ensureGitIgnore();

    // 5. Strict parity check by reloading v2 from disk.
    const auto reloadedFiles = readFilesV2(true);
    const auto check = Library::decodeV2(reloadedFiles);
    require(check.docSlices.size() == lib.docSlices.size(), "迁移校验失败：文档数不一致");
    require(check.partDoc.size() == lib.partDoc.size(), "迁移校验失败：碎片数不一致");
    require(check.owners.size() == lib.owners.size(), "迁移校验失败：源块数不一致");
    for (const auto &pid : lib.partDoc.keys()) {
        const auto a = lib.part(pid), b = check.part(pid);
        require(a.id == b.id && a.segment == b.segment && a.reference == b.reference &&
                a.title == b.title && a.body == b.body && a.tags() == b.tags() && a.context() == b.context(),
                "迁移校验失败：碎片内容不一致 " + pid);
    }
    require(check.allLinks().size() == oldIndexObj.value("links").toArray().size(),
            "迁移校验失败：连线总数不一致");
    require(check.allFormulas().size() == oldIndexObj.value("formulaAttachments").toObject().size(),
            "迁移校验失败：公式附件数不一致");
    require(requiredAssets(lib) == requiredAssets(check), "迁移校验失败：附件引用不一致");

    // 6. Verify backup still intact, then remove old index.json.
    require(fileHash(backupPath) == oldIndexHash, "迁移期间旧索引备份变化");
    require(root.remove(v1IndexKey), "无法移除已迁移的旧 index.json");
    recoveryInfo = "已无损升级为分片存储（旧索引备份：" + QFileInfo(backupRel).fileName() + "）";
    return true;
}

void Vault::recordStampsFromDisk(const QStringList &keys) {
    std::lock_guard<std::mutex> lk(state->mutex);
    state->knownFiles.clear();
    for (const auto &key : keys) {
        const auto full = root.filePath(key);
        if (QFileInfo::exists(full)) state->knownFiles[key] = computeStamp(full, true);
    }
}

Library Vault::load() {
    writable(root, true);
    Lease lock(root);
    recover();
    migrateV1ToV2();
    v2Format = root.exists(v2ManifestKey);
    if (v2Format) {
        ensureGitIgnore();
        const auto files = readFilesV2();
        auto result = Library::decodeV2(files);
        // Seed historyCount / lastHistoryOrder from existing jsonl files so new commits emit compact deltas.
        QDir hDir(root.filePath(".chenxi/history"));
        if (hDir.exists()) {
            for (const auto &docId : result.order()) {
                const auto lines = readHistoryJsonl(root, docId);
                if (lines.isEmpty()) continue;
                result.historyCount[docId] = lines.size();
                const auto rebuilt = Library::reconstructHistory(lines, result.docSlice(docId)->doc.order);
                if (!rebuilt.isEmpty()) {
                    const auto arr = rebuilt.first().toObject().value("order").toArray();
                    QStringList lastOrder;
                    for (const auto &v : arr) lastOrder << v.toString();
                    result.lastHistoryOrder[docId] = lastOrder;
                }
            }
        }
        std::lock_guard<std::mutex> lk(state->mutex);
        state->knownFiles.clear();
        for (auto it = files.cbegin(); it != files.cend(); ++it) {
            state->knownFiles[it.key()] = computeStamp(root.filePath(it.key()), false, &it.value());
        }
        return result;
    }
    const auto files = readFilesV1();
    auto result = Library::decodeV1(files);
    std::lock_guard<std::mutex> lk(state->mutex);
    state->knownFiles.clear();
    for (auto it = files.cbegin(); it != files.cend(); ++it) {
        state->knownFiles[it.key()] = computeStamp(root.filePath(it.key()), false, &it.value());
    }
    return result;
}

bool Vault::external() const {
    if (root.exists(pendingKey)) return true;
    // Enumerate tracked directories (zero file content reads).
    QSet<QString> currentKeys;
    for (QString folder : {"documents", "concepts"}) {
        QDir dir(root.filePath(folder));
        if (!dir.exists()) return true;
        for (const auto &entry : dir.entryInfoList({"*.md"}, QDir::Files | QDir::Hidden | QDir::System)) {
            currentKeys.insert(folder + "/" + entry.fileName());
        }
    }
    if (v2Format) {
        if (root.exists(v2ManifestKey)) currentKeys.insert(v2ManifestKey);
        if (root.exists(v2StudyKey)) currentKeys.insert(v2StudyKey);
        QDir dm(root.filePath(".chenxi/docs"));
        if (dm.exists()) {
            for (const auto &entry : dm.entryInfoList({"*.json"}, QDir::Files | QDir::Hidden | QDir::System)) {
                currentKeys.insert(".chenxi/docs/" + entry.fileName());
            }
        }
    } else if (root.exists(v1IndexKey)) {
        currentKeys.insert(v1IndexKey);
    }

    QMap<QString, FileStamp> snapshot;
    {
        std::lock_guard<std::mutex> lk(state->mutex);
        snapshot = state->knownFiles;
    }
    if (currentKeys.size() != snapshot.size()) return true;
    for (auto it = snapshot.cbegin(); it != snapshot.cend(); ++it) {
        if (!currentKeys.contains(it.key())) return true;
        const auto full = root.filePath(it.key());
        QFileInfo info(full);
        if (!info.exists() || !info.isFile()) return true;
        const qint64 mtime = info.lastModified().toMSecsSinceEpoch();
        const qint64 size = info.size();
        if (mtime == it.value().mtimeMs && size == it.value().size) continue;
        // Only hash THIS single file when timestamp/size differs.
        try {
            if (fileHash(full) != it.value().sha256) return true;
        } catch (...) {
            return true;
        }
    }
    return false;
}

SaveBatch Vault::prepareBatch(const Library &before, const Library &after, bool includeHistory) const {
    SaveBatch batch;
    // Detect modified / added docs.
    for (auto it = after.docSlices.cbegin(); it != after.docSlices.cend(); ++it) {
        const auto &docId = it.key();
        const auto &nextSlice = it.value();
        auto bit = before.docSlices.constFind(docId);
        if (bit == before.docSlices.cend()) {
            batch.writes[nextSlice->doc.key] = after.encodeMarkdown(docId);
            batch.writes[".chenxi/docs/" + docId + ".json"] = after.encodeDocMeta(docId);
            continue;
        }
        const auto &prevSlice = bit.value();
        if (prevSlice.get() == nextSlice.get()) continue;
        const bool sameLineage = (prevSlice->originId != 0 && prevSlice->originId == nextSlice->originId);
        if (!sameLineage || prevSlice->contentRev != nextSlice->contentRev) {
            const auto nextMd = after.encodeMarkdown(docId);
            if (!sameLineage) {
                if (before.encodeMarkdown(docId) != nextMd) batch.writes[nextSlice->doc.key] = nextMd;
            } else {
                batch.writes[nextSlice->doc.key] = nextMd;
            }
        }
        if (!sameLineage || prevSlice->metaRev != nextSlice->metaRev) {
            const auto nextMeta = after.encodeDocMeta(docId);
            if (!sameLineage) {
                if (before.encodeDocMeta(docId) != nextMeta) batch.writes[".chenxi/docs/" + docId + ".json"] = nextMeta;
            } else {
                batch.writes[".chenxi/docs/" + docId + ".json"] = nextMeta;
            }
        }
    }
    // Detect deleted docs.
    for (auto it = before.docSlices.cbegin(); it != before.docSlices.cend(); ++it) {
        if (!after.docSlices.contains(it.key())) {
            batch.removals.insert(it.value()->doc.key);
            batch.removals.insert(".chenxi/docs/" + it.key() + ".json");
        }
    }
    // Manifest & study slices.
    if (before.manifest.get() != after.manifest.get()) {
        const bool sameM = (before.manifest->originId != 0 && before.manifest->originId == after.manifest->originId);
        if (!sameM || before.manifest->rev != after.manifest->rev) {
            const auto nextM = after.encodeManifest();
            if (!sameM) {
                if (before.encodeManifest() != nextM) batch.writes[v2ManifestKey] = nextM;
            } else {
                batch.writes[v2ManifestKey] = nextM;
            }
        }
    }
    if (before.study.get() != after.study.get()) {
        const bool sameS = (before.study->originId != 0 && before.study->originId == after.study->originId);
        if (!sameS || before.study->rev != after.study->rev) {
            const bool hasStudy = !after.study->schedules.isEmpty() || !after.study->flashcardDecks.isEmpty() ||
                                  !after.study->flashcards.isEmpty() || !after.study->uiSaved.isEmpty();
            if (!sameS) {
                const bool hadStudy = !before.study->schedules.isEmpty() || !before.study->flashcardDecks.isEmpty() ||
                                      !before.study->flashcards.isEmpty() || !before.study->uiSaved.isEmpty();
                if (hasStudy && (!hadStudy || before.encodeStudy() != after.encodeStudy()))
                    batch.writes[v2StudyKey] = after.encodeStudy();
                else if (!hasStudy && hadStudy && root.exists(v2StudyKey))
                    batch.removals.insert(v2StudyKey);
            } else {
                if (hasStudy) batch.writes[v2StudyKey] = after.encodeStudy();
                else if (root.exists(v2StudyKey)) batch.removals.insert(v2StudyKey);
            }
        }
    }
    // Compact history appends.
    if (includeHistory && !after.pendingHistory.isEmpty()) {
        std::lock_guard<std::mutex> lk(state->mutex);
        for (auto hi = after.pendingHistory.cbegin(); hi != after.pendingHistory.cend(); ++hi) {
            for (const auto &entry : hi.value()) {
                const auto hid = entry.value("id").toString();
                if (!state->markHistoryFlushed(hid)) continue;
                batch.historyAppends[hi.key()].append(QJsonDocument(entry).toJson(QJsonDocument::Compact) + '\n');
            }
        }
    }
    return batch;
}

void Vault::executeBatch(const SaveBatch &batch) {
    if (batch.writes.isEmpty() && batch.removals.isEmpty() && batch.historyAppends.isEmpty()) return;
    writable(root);
    Lease lock(root);

    // 1. Lightweight per-file external conflict check (ONLY touched files!).
    QStringList allTouched = batch.writes.keys();
    for (const auto &r : batch.removals) allTouched << r;
    const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
    for (const auto &key : std::as_const(allTouched)) {
        require(validKey(key), "非法文档路径 " + key);
        const auto dest = root.filePath(key);
        require(plain(QFileInfo(dest)), "路径包含链接 " + key);
        FileStamp known;
        bool tracked = false;
        {
            std::lock_guard<std::mutex> lk(state->mutex);
            auto it = state->knownFiles.constFind(key);
            if (it != state->knownFiles.cend()) { known = *it; tracked = true; }
        }
        const bool exists = QFileInfo::exists(dest);
        if (!tracked) {
            // New file being created — OK if absent; if already present check only on removal.
            if (batch.removals.contains(key) && exists)
                require(false, "副本已被外部修改，已停止写入 " + key);
            continue;
        }
        require(exists, "副本文件已被外部移除，已停止写入 " + key);
        QFileInfo info(dest);
        const qint64 mtime = info.lastModified().toMSecsSinceEpoch();
        const qint64 size = info.size();
        const bool fastMatch = (mtime == known.mtimeMs && size == known.size);
        const bool veryRecent = qAbs(nowMs - mtime) < 2000;
        if (!fastMatch || veryRecent) {
            require(fileHash(dest) == known.sha256, "副本已被外部修改，已停止写入。请重开核对。");
        }
    }

    // 2. Single-doc fast path (<= 2 touched files): direct atomic QSaveFile replace, zero .pending.json overhead!
    const int touchedCount = batch.writes.size() + batch.removals.size();
    const bool useJournal = touchedCount > 2;
    if (useJournal) {
        QJsonArray journal;
        for (const auto &key : std::as_const(allTouched)) {
            const auto dest = root.filePath(key);
            Json item{{"key", key}, {"before", QJsonValue::Null}, {"previous", QJsonValue::Null}, {"after", QJsonValue::Null}};
            if (QFileInfo::exists(dest)) {
                const auto prev = readUtf8(dest);
                item["before"] = digest(prev);
                item["previous"] = QString::fromUtf8("x" + prev).mid(1);
            }
            if (batch.writes.contains(key)) {
                item["after"] = QString::fromUtf8(batch.writes.value(key));
            }
            journal.append(item);
        }
        const auto checksum = digest(QJsonDocument(journal).toJson(QJsonDocument::Compact));
        for (int i = 0; i < journal.size(); ++i) {
            auto item = journal.at(i).toObject();
            item["nativeTransactionSha256"] = checksum;
            journal.replace(i, item);
        }
        require(!root.exists(pendingKey), "有未完成事务，请重新载入");
        replaceFast(root.filePath(pendingKey), QJsonDocument(journal).toJson(QJsonDocument::Compact));
    }

    // 3. Apply dirty writes and removals atomically.
    for (auto it = batch.writes.cbegin(); it != batch.writes.cend(); ++it) {
        replaceFast(root.filePath(it.key()), it.value());
    }
    for (const auto &key : batch.removals) {
        const auto dest = root.filePath(key);
        if (QFileInfo::exists(dest)) require(QFile::remove(dest), "无法移除文档 " + key);
    }
    if (useJournal) {
        require(root.remove(pendingKey), "保存事务未结束");
    }

    // 4. Append compact history delta lines (cold log, outside watcher scope).
    if (!batch.historyAppends.isEmpty()) {
        root.mkpath(".chenxi/history");
        for (auto hi = batch.historyAppends.cbegin(); hi != batch.historyAppends.cend(); ++hi) {
            const auto hKey = ".chenxi/history/" + hi.key() + ".jsonl";
            if (!validKey(hKey)) continue;
            QFile hf(root.filePath(hKey));
            if (hf.open(QIODevice::WriteOnly | QIODevice::Append)) {
                for (const auto &line : hi.value()) hf.write(line);
                hf.close();
            }
        }
    }

    // 5. Update known file stamps BEFORE releasing lock (prevents false watcher external alerts).
    {
        std::lock_guard<std::mutex> lk(state->mutex);
        for (auto it = batch.writes.cbegin(); it != batch.writes.cend(); ++it) {
            state->knownFiles[it.key()] = computeStamp(root.filePath(it.key()), false, &it.value());
        }
        for (const auto &key : batch.removals) {
            state->knownFiles.remove(key);
        }
    }
}

void Vault::save(const Library &before, const Library &after) {
    saveSync(before, after);
}

void Vault::saveSync(const Library &before, const Library &after) {
    if (worker && worker->hasPending()) {
        QString err;
        require(worker->flush(&err), err);
    }
    const auto batch = prepareBatch(before, after, true);
    executeBatch(batch);
}

quint64 Vault::saveAsync(const Library &before, const Library &after,
                         std::function<void(quint64 seq, QString error)> onDone) {
    auto batch = prepareBatch(before, after, true);
    if (batch.writes.isEmpty() && batch.removals.isEmpty() && batch.historyAppends.isEmpty()) {
        if (onDone) onDone(0, {});
        return 0;
    }
    ensureWorker();
    return worker->enqueue(std::move(batch), std::move(onDone));
}

bool Vault::flushSync(QString *errorOut) {
    if (!worker) return true;
    return worker->flush(errorOut);
}

QList<Json> Vault::readHistoryJsonl(const QDir &vaultRoot, const QString &docId) {
    QList<Json> out;
    const auto path = vaultRoot.filePath(".chenxi/history/" + docId + ".jsonl");
    QFile f(path);
    if (!f.exists() || !f.open(QIODevice::ReadOnly)) return out;
    while (!f.atEnd()) {
        const auto line = f.readLine().trimmed();
        if (line.isEmpty()) continue;
        const auto doc = QJsonDocument::fromJson(line);
        if (doc.isObject()) out.append(doc.object());
    }
    return out;
}

QMap<QString, FileStamp> Vault::knownStamps() const {
    std::lock_guard<std::mutex> lk(state->mutex);
    return state->knownFiles;
}

bool Vault::importIniState(Library &lib, const QString &iniPath, const QString &vaultProfileKey, int *importedCount) {
    if (iniPath.isEmpty() || !QFileInfo::exists(iniPath)) return false;
    QSettings ini(iniPath, QSettings::IniFormat);
    int count = 0;

    auto setVaultStr = [&](const QString &field, const QString &val) {
        if (val.isEmpty()) return;
        lib.mutateManifest().vaultState[field] = val;
        ++count;
    };

    if (!vaultProfileKey.isEmpty()) {
        const QString viewsPrefix = vaultProfileKey + "/views";
        setVaultStr("dailyFavorites", ini.value(viewsPrefix + "/daily-favorites-v1").toString());
        setVaultStr("imageExpand", ini.value(viewsPrefix + "/img-expand-v1").toString());

        const auto favDocsVar = ini.value(vaultProfileKey + "/library/favorites");
        if (favDocsVar.isValid()) {
            const auto favDocs = favDocsVar.toStringList();
            if (!favDocs.isEmpty()) {
                QJsonArray arr;
                for (const auto &d : favDocs) if (!d.isEmpty()) arr.append(d);
                if (!arr.isEmpty()) {
                    lib.mutateManifest().vaultState["favoriteDocs"] = QString::fromUtf8(QJsonDocument(arr).toJson(QJsonDocument::Compact));
                    ++count;
                }
            }
        }
        setVaultStr("derivationConfig", ini.value(vaultProfileKey + "/derivation/json").toString());

        const auto studySaved = ini.value(vaultProfileKey + "/study/saved").toString();
        if (!studySaved.isEmpty()) {
            lib.mutateStudy().uiSaved = studySaved;
            ++count;
        }

        // Per-document & per-placement UI state.
        ini.beginGroup(viewsPrefix);
        const auto keys = ini.allKeys();
        for (const auto &rawKey : keys) {
            const auto key = QString(rawKey).replace('\\', '/');
            const auto val = ini.value(rawKey).toString();
            if (val.isEmpty()) continue;

            if (key.startsWith("strip-")) {
                const auto docId = key.mid(6);
                if (lib.hasDoc(docId)) {
                    lib.mutateDoc(docId, false).ui["strip"] = val;
                    ++count;
                }
            } else if (key.startsWith("img-pins-")) {
                const auto rest = key.mid(9);
                const int assetIdx = rest.indexOf("-assets/");
                if (assetIdx > 0) {
                    const auto pid = rest.left(assetIdx);
                    const auto assetPath = rest.mid(assetIdx + 1); // starts with "assets/"
                    if (lib.hasPart(pid)) {
                        const auto sid = lib.part(pid).segment;
                        const auto oDoc = lib.ownerDocumentOf(sid);
                        if (!oDoc.isEmpty() && lib.hasDoc(oDoc)) {
                            const auto parsed = QJsonDocument::fromJson(val.toUtf8());
                            if (parsed.isArray()) {
                                auto &ds = lib.mutateDoc(oDoc, false);
                                auto seg = ds.segments.value(sid);
                                auto pins = seg.value("imagePins").toObject();
                                pins[assetPath] = parsed.array();
                                seg["imagePins"] = pins;
                                ds.segments[sid] = seg;
                                ++count;
                            }
                        }
                    }
                }
            } else {
                static const QList<QPair<QString, QString>> buckets{
                    {"sheets-", "sheets"},
                    {"folds-", "folds"},
                    {"tables-", "tables"},
                    {"row-favs-", "rowFavs"},
                    {"dismissed-autolinks-", "dismissedAutoLinks"}
                };
                for (const auto &pair : buckets) {
                    if (!key.startsWith(pair.first)) continue;
                    const auto pid = key.mid(pair.first.size());
                    const auto docId = lib.documentOf(pid);
                    if (!docId.isEmpty() && lib.hasDoc(docId)) {
                        auto &ds = lib.mutateDoc(docId, false);
                        auto obj = ds.ui.value(pair.second).toObject();
                        obj[pid] = val;
                        ds.ui[pair.second] = obj;
                        ++count;
                    }
                    break;
                }
            }
        }
        ini.endGroup();
    }

    const auto sheetTpls = ini.value("reading/sheetTemplates").toString();
    if (!sheetTpls.isEmpty() && sheetTpls != "[]") {
        setVaultStr("sheetTemplates", sheetTpls);
    }

    lib.mutateManifest().vaultState["iniMigrated"] = true;
    if (importedCount) *importedCount = count;
    return true;
}

QString Vault::asset(QString path) const {
    path = path.trimmed();
    if (path.startsWith('<') && path.endsWith('>')) path = path.mid(1, path.size() - 2).trimmed();
    if (path.startsWith("../assets/")) path.remove(0, 3);
    else if (path.startsWith("./assets/")) path.remove(0, 2);
    if (!QRegularExpression(R"(^assets/[^/\\:]+$)").match(path).hasMatch()) return {};
    QFileInfo info(root.filePath(path));
    if (!info.isFile() || !plain(info) || !plain(QFileInfo(root.filePath("assets")))) return {};
    return info.absoluteFilePath();
}

static void installAsset(const QDir &root, const QString &staged, const QString &key, const QByteArray &expected) {
    const auto dest = root.filePath(key);
    require(fileHash(staged) == expected, "临时附件回读失败");
    writable(root);
    require(plain(QFileInfo(dest)), "附件目标为链接");
    try { detail::finishCreate(staged, dest); }
    catch (...) {
        if (!QFileInfo::exists(dest)) throw;
    }
#ifdef FOLIO_MEDIA_TEST
    media_test::intercept(dest, "published");
#endif
}

QString Vault::putPng(QByteArray data) {
    writable(root);
    QString key = "assets/" + digest(data) + ".png";
    if (asset(key).isEmpty()) {
        QTemporaryDir stage(root.filePath(".chenxi/.ingest-XXXXXX"));
        require(stage.isValid(), "无法暂存图片，请检查可用空间");
        const auto staged = stage.filePath("image.png");
        replaceDurable(staged, data);
        installAsset(root, staged, key, sha256Raw(data));
    }
    require(fileHash(root.filePath(key)) == sha256Raw(data), "同名图片内容已改变，请检查附件");
    return key;
}

QString Vault::importPdf(QString path) {
    writable(root);
    QFile f(path);
    require(f.open(QIODevice::ReadOnly) && f.peek(1024).contains("%PDF-"), "无法打开 PDF");
    QCryptographicHash hash(QCryptographicHash::Sha256);
    const auto size = f.size();
    require(hash.addData(&f) && f.error() == QFile::NoError && f.pos() == size, "PDF 读取失败");
    QString key = "assets/" + QString::fromLatin1(hash.result().toHex()) + ".pdf";
    if (asset(key).isEmpty()) {
        QTemporaryDir stage(root.filePath(".chenxi/.ingest-XXXXXX"));
        require(stage.isValid(), "无法暂存 PDF，请检查可用空间");
        const auto staged = stage.filePath("source.pdf");
        detail::AtomicFile output(staged);
        require(f.seek(0) && output.open(QIODevice::WriteOnly), "无法暂存 PDF");
        QCryptographicHash copied(QCryptographicHash::Sha256);
        while (!f.atEnd()) {
            const auto bytes = f.read(1024 * 1024);
            require(!bytes.isEmpty() && output.write(bytes) == bytes.size(), "PDF 写入失败，请检查可用空间");
            copied.addData(bytes);
        }
        require(f.error() == QFile::NoError && output.pos() == size && copied.result() == hash.result(), "复制期间 PDF 已改变");
        require(detail::publish(output), "PDF 未能完整写入，已停止导入");
        installAsset(root, staged, key, hash.result());
    }
    require(fileHash(root.filePath(key)) == hash.result(), "PDF 校验失败");
    return key;
}

static QString uniqueName(const QDir &dir, QString base, QString suffix = {}) {
    auto name = base + suffix;
    for (int n = 2; dir.exists(name); ++n) name = base + " (" + QString::number(n) + ")" + suffix;
    return name;
}

namespace detail {
void finishCreate(const QString &from, const QString &to) {
#ifdef Q_OS_WIN
    const auto src = QDir::toNativeSeparators(from).toStdWString();
    const auto dst = QDir::toNativeSeparators(to).toStdWString();
    for (int i = 0;; ++i) {
        if (MoveFileExW(src.c_str(), dst.c_str(), 0)) return;
        const auto code = GetLastError();
        const bool busy = code == ERROR_SHARING_VIOLATION || code == ERROR_ACCESS_DENIED || code == ERROR_LOCK_VIOLATION;
        require(busy && i < 10 && !QFileInfo::exists(to), QString("无法完成文件或目录写入，请检查占用情况（Windows %1）").arg(code));
        QThread::msleep(qMin(120, 20 * (i + 1)));
    }
#else
    require(QDir().rename(from, to), "无法完成建库");
#endif
}
}

QString Vault::create(const QString &parent, QString name, QString bundle, QString expected, bool preview) {
    QDir target(parent);
    require(target.exists() && plain(QFileInfo(parent)), "请选择普通目录");
    name = name.trimmed();
    require(!name.isEmpty() && validKey("documents/" + name + ".md") && !name.contains('/') && !name.endsWith('.'), "库名无效");
    QTemporaryDir temp(target.filePath(".folio-stage-XXXXXX"));
    require(temp.isValid(), "无法建立临时库");
    QDir stage(temp.path());
    for (QString k : {"documents", "concepts", "assets", ".chenxi", ".chenxi/docs", ".chenxi/history"})
        require(stage.mkdir(k), "无法建立笔记库目录");

    Library decoded;
    if (bundle.isEmpty()) {
        decoded.createDocument("第一篇笔记", false);
    } else {
        detail::BundleReader reader(bundle, stage, [](QString key) { return !key.contains("..") && validKey(key, true); });
        const auto data = reader.read(expected);
        require(data["format"] == "folio-workspace-bundle" && data["version"].toInt() == 1 && data["files"].isObject(),
                "数据包格式无效");
        Files files;
        const auto entries = data["files"].toObject();
        for (auto it = entries.begin(); it != entries.end(); ++it) {
            auto key = it.key();
            require(!key.contains("..") && validKey(key) && it.value().isString(), "数据包包含非法路径 " + key);
            files[key] = it.value().toString().toUtf8();
        }
        if (!files.contains(v1IndexKey) && !files.contains(v2ManifestKey)) files.insert(v1IndexKey, blankIndex());
        decoded = Library::decode(files);
    }
    if (!preview) {
        for (const auto &assetKey : requiredAssets(decoded))
            require(validKey(assetKey, true) && QFileInfo(stage.filePath(assetKey)).isFile(), "数据包附件缺失 " + assetKey);
    }
    const auto v2Files = decoded.encode();
    for (auto it = v2Files.cbegin(); it != v2Files.cend(); ++it) replaceDurable(stage.filePath(it.key()), it.value());
    for (auto hi = decoded.pendingHistory.cbegin(); hi != decoded.pendingHistory.cend(); ++hi) {
        QByteArray buf;
        for (const auto &entry : hi.value()) { buf.append(QJsonDocument(entry).toJson(QJsonDocument::Compact)); buf.append('\n'); }
        if (!buf.isEmpty()) replaceDurable(stage.filePath(".chenxi/history/" + hi.key() + ".jsonl"), buf);
    }
    replaceDurable(stage.filePath(".chenxi/native-sample"), "FolioNative-1\n");
    Vault check(stage.path());
    check.load();
    const auto destination = target.absoluteFilePath(uniqueName(target, name));
    detail::finishCreate(stage.absolutePath(), destination);
    temp.setAutoRemove(false);
    return destination;
}

QString Vault::exportBundle(QString parent) const {
    writable(root);
    QDir dir(parent);
    require(dir.exists() && plain(QFileInfo(parent)) &&
            !(dir.canonicalPath() + "/").startsWith(root.canonicalPath() + "/", Qt::CaseInsensitive), "请选择库外的目录");
    Lease lock(root);
    require(!external(), "外部修改尚未载入，取消导出");
    const auto lib = Library::decodeV2(readFilesV2());
    for (const auto &key : requiredAssets(lib)) require(!asset(key).isEmpty(), "附件缺失，未导出不完整的数据包 " + key);
    const auto v1Files = lib.encodeBundleV1(&root);
    Json files;
    for (auto i = v1Files.cbegin(); i != v1Files.cend(); ++i) files[i.key()] = QString::fromUtf8("x" + i.value()).mid(1);
    auto output = dir.absoluteFilePath(uniqueName(dir, root.dirName(), ".folio.json"));
    auto staging = dir.absoluteFilePath(".folio-export-" + uid("") + ".tmp");
    detail::AtomicFile file(staging);
    require(file.open(QIODevice::WriteOnly), "无法创建数据包");
    auto write = [&](const QByteArray &v) { require(file.write(v) == v.size(), "写入数据包失败"); };
    auto header = QJsonDocument(Json{
        {"format", "folio-workspace-bundle"}, {"version", 1}, {"appVersion", "0.7.0-native-r11.1"},
        {"exportedAt", now()}, {"files", files}
    }).toJson(QJsonDocument::Compact);
    header.chop(1);
    write(header);
    write(",\"assets\":{");
    bool first = true;
    Files manifest;
    QDir assets(root.filePath("assets"));
    for (const auto &info : assets.entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System)) {
        auto key = "assets/" + info.fileName();
        require(plain(info) && info.isFile() && !key.contains("..") && validKey(key, true),
                "附件不在数据包支持范围，请用整库副本保留 " + key);
        QFile source(info.filePath());
        require(source.open(QIODevice::ReadOnly), "读取附件失败 " + key);
        if (!first) write(",");
        first = false;
        write("\"" + key.toUtf8() + "\":\"");
        QCryptographicHash hash(QCryptographicHash::Sha256);
        QByteArray buffer(3 * 262144, Qt::Uninitialized);
        qint64 size = 0;
        while (!source.atEnd()) {
            auto length = source.read(buffer.data(), buffer.size());
            require(length > 0 && (length == buffer.size() || source.atEnd()), "附件未读完 " + key);
            hash.addData(QByteArrayView(buffer.constData(), length));
            write(buffer.first(length).toBase64());
            size += length;
        }
        require(size == info.size() && size > 0 && source.error() == QFileDevice::NoError, "附件已变化或为空 " + key);
        const auto base = info.completeBaseName();
        if (base.contains(QRegularExpression("^(?:import-)?[0-9a-fA-F]{64}$")))
            require(!base.right(64).compare(QString::fromLatin1(hash.result().toHex()), Qt::CaseInsensitive), "附件哈希不匹配 " + key);
        manifest[info.fileName()] = hash.result();
        write("\"");
    }
    write("}}");
    for (const auto &info : QDir(assets.path()).entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System))
        require(info.isFile() && manifest.take(info.fileName()) == fileHash(info.filePath()), "导出时附件已变化 " + info.fileName());
    require(manifest.isEmpty() && !external() && detail::publish(file), "库发生变化或数据包写入失败");
    require(QFile::rename(staging, output), "导出目标已存在，未覆盖 " + output);
    return output;
}

QString Vault::exportNote(const Library &lib, QString docId, const QString &parent, const QJsonArray &chapters) const {
    auto *ds = lib.docSlice(docId);
    require(ds != nullptr, "文档不存在");
    const auto &d = ds->doc;
    QDir target(parent);
    require(!d.key.isEmpty() && target.exists() && plain(QFileInfo(parent)), "请选择可写的普通目录");
    const auto base = root.canonicalPath();
    require(!(target.canonicalPath() + "/").startsWith(base + "/", Qt::CaseInsensitive), "请选择测试库之外的导出目录");
    QString title = d.title.left(90).replace(QRegularExpression(R"([<>:"/\\|?*\x00-\x1f])"), "_");
    while (title.endsWith('.') || title.endsWith(' ')) title.chop(1);
    if (title.isEmpty() || QRegularExpression("^(CON|AUX|PRN|NUL|LPT[0-9]|COM[0-9])(\\.|$)",
                                              QRegularExpression::CaseInsensitiveOption).match(title).hasMatch())
        title.prepend("Folio-");
    QStringList blocks{"# " + d.title};
    auto description = d.header.section('\n', 1).trimmed();
    if (!description.isEmpty())
        blocks << description.replace(QRegularExpression(R"((\]\(<?)(?:\.\./|\./)assets/)"), "\\1assets/");
    QSet<QString> assets;
    const auto paper = ds->docMeta["pdfSource"].toObject()["path"].toString();
    if (paper.startsWith("assets/")) assets.insert(paper);
    auto source = [&](Json src) {
        auto path = src["path"].toString();
        if (path.isEmpty()) return;
        if (path.startsWith("../assets/")) path.remove(0, 3);
        if (path.startsWith("assets/")) assets.insert(path);
        const int page = src["page"].toInt();
        if (page) path += "#page=" + QString::number(page);
        blocks << "[" + (page ? "出处 · 第 " + QString::number(page) + " 页" : QString("出处")) + "](<" + path.replace(">", "%3E") + ">)";
    };
    QStringList order;
    if (chapters.isEmpty()) order = lib.readingOrder(docId);
    else {
        QSet<QString> remaining(d.order.begin(), d.order.end());
        for (const auto &value : chapters) {
            auto entry = value.toObject();
            auto pid = entry["id"].toString();
            require(remaining.remove(pid), "成文顺序已变化，请重新导出");
            order << pid;
        }
        require(remaining.isEmpty(), "成文缺少碎片，已取消导出");
    }
    const auto frames = ds->docMeta["frames"].toArray();
    const auto links = lib.docLinks(docId);
    QString lastFrame;
    for (const auto &pid : order) {
        QString frame;
        for (const auto &f : frames)
            if (f.toObject()["memberIds"].toArray().contains(pid)) frame = f.toObject()["title"].toString();
        if (!frame.isEmpty() && frame != lastFrame)
            blocks << "<!-- 组框：" + QString(frame).replace(QRegularExpression("\\r?\\n+"), " ").replace("-->", " - ").replace(QRegularExpression("--+"), " - ").trimmed() + " -->";
        lastFrame = frame;
        const auto ref = lib.part(pid);
        const auto p = lib.part(lib.owners.value(ref.segment));
        require(!p.id.isEmpty() && p.segment == ref.segment && !p.reference, "引用的源碎片不存在，已停止导出");
        const auto ownerFas = lib.docFormulas(lib.ownerDocumentOf(p.segment));
        for (const auto &formula : ownerFas) {
            if (formula["cardId"] != p.segment) continue;
            auto original = formula["cropAsset"].toString();
            auto pdf = formula["source"].toObject()["pdfPath"].toString();
            for (auto key : {original, pdf}) {
                if (key.startsWith("../assets/")) key.remove(0, 3);
                if (key.startsWith("assets/")) assets.insert(key);
            }
        }
        blocks << "## " + p.title;
        if (!p.body.isEmpty()) blocks << p.body;
        for (const auto &item : links) {
            auto edge = item.toObject();
            if (edge["b"] != p.segment || edge["documentId"].toString(docId) != docId) continue;
            auto origin = lib.part(lib.owners.value(edge["a"].toString()));
            for (const auto &value : edge["rowRefs"].toArray()) {
                auto r = value.toObject();
                if (origin.id.isEmpty() || resolveLine(p.body, r["targetAnchor"].toObject()) < 0) continue;
                const bool whole = r["sourceWholeCard"].toBool();
                const int line = whole ? 0 : resolveLine(origin.body, r["sourceAnchor"].toObject());
                if (line < 0) continue;
                const auto preview = origin.body.section('\n', line, line);
                const auto suffix = whole ? QString() : " · L" + QString::number(line + 1);
                blocks << "  - ← " + origin.title + suffix + "\n    " +
                    (whole ? origin.title + (preview.isEmpty() ? QString() : "\n  \n  " + preview) : preview);
            }
        }
        if (!ref.context().isEmpty()) blocks << ref.context();
        const auto src = lib.meta("segments", ref.segment)["source"].toObject();
        if (src["type"] == "web") blocks << "";
        else source(src);
        if (ref.reference) blocks << "> 引用自《" + lib.doc(lib.documentOf(p.id)).title + "》";
    }
    auto markdown = blocks.join("\n\n") + "\n";
    static const QRegularExpression assetRx(R"(\]\(<?(?:\./)?(assets/[^<>\n)]+)>?\))");
    auto matches = assetRx.globalMatch(markdown);
    while (matches.hasNext()) assets.insert(matches.next().captured(1));
    for (const auto &key : assets) require(!asset(key).isEmpty(), "找不到附件 " + key);
    QString name = title;
    for (int i = 2; target.exists(name); i++) name = title + " (" + QString::number(i) + ")";
    const auto destination = target.absoluteFilePath(name);
    QTemporaryDir temp(target.filePath(".folio-note-XXXXXX"));
    require(temp.isValid(), "无法创建导出目录");
    target = QDir(temp.path());
    if (!assets.isEmpty()) require(target.mkdir("assets"), "无法创建附件目录");
    for (const auto &key : assets) {
        auto from = asset(key), to = target.filePath(key);
        require(QFile::copy(from, to) && fileHash(from) == fileHash(to), "附件复制或校验失败 " + key);
    }
    const auto path = target.filePath(title + ".md");
    replaceDurable(path, markdown.toUtf8());
    detail::finishCreate(temp.path(), destination);
    temp.setAutoRemove(false);
    return QDir(destination).filePath(title + ".md");
}
}
