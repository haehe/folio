#include "services.h"
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QProcess>
#include <QStandardPaths>
#include <QTimer>

namespace {
bool isValidHttpsProxy(const QString &proxy) {
    if (proxy.isEmpty()) return true;
    QUrl prefix(proxy);
    return prefix.isValid() && !prefix.host().isEmpty() && prefix.scheme() == "https"
        && prefix.userInfo().isEmpty() && !prefix.hasQuery() && !prefix.hasFragment();
}

QString applyProxy(const QString &proxy, const QString &url) {
    if (proxy.isEmpty()) return url;
    return proxy + (proxy.endsWith('/') ? "" : "/") + url;
}

bool verifyFileDigest(const QString &path, qint64 expectedSize, const QByteArray &expectedSha256) {
    QFileInfo fi(path);
    if (!fi.isFile() || fi.isSymLink() || fi.isJunction()) return false;
    if (expectedSize <= 0 || fi.size() != expectedSize) return false;
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) return false;
    QCryptographicHash h(QCryptographicHash::Sha256);
    if (!h.addData(&f) || f.error() != QFile::NoError || f.pos() != expectedSize || f.size() != expectedSize)
        return false;
    return h.result().toHex().toLower() == expectedSha256.toLower();
}
}

Services::~Services(){
    if(transfer){
        auto reply=transfer.data();reply->disconnect(this);reply->abort();reply->deleteLater();
    }
}

bool Services::worker()const{return QFileInfo::exists(QCoreApplication::applicationDirPath()+"/FolioOCR.exe");}
bool Services::installed()const{return QFileInfo::exists(QCoreApplication::applicationDirPath()+"/installed.marker");}
bool Services::localTest()const{return QCoreApplication::applicationDirPath().contains("LocalTest",Qt::CaseInsensitive);}

QVariantMap Services::pickUpdateAsset() const {
    if (!info.value("newer").toBool()) return {};
    const auto list = info.value("assets").toList();
    auto validAsset = [](const QVariantMap &a) {
        const QString url = a.value("url").toString();
        const qint64 sz = a.value("size").toLongLong();
        const QByteArray sha = a.value("sha256").toByteArray();
        return url.startsWith("https://") && sz > 0 && sha.size() == 64;
    };
    QVariantMap bestSetup, bestExe, bestWinZip, bestAnyZip;
    for (const auto &entry : list) {
        const auto a = entry.toMap();
        if (!validAsset(a)) continue;
        const QString name = a.value("name").toString().toLower();
        if (name.endsWith(".exe")) {
            if (name.contains("setup") && bestSetup.isEmpty()) bestSetup = a;
            else if (bestExe.isEmpty()) bestExe = a;
        } else if (name.endsWith(".zip") && !name.contains("sources")) {
            if (name.contains("win-x64") && bestWinZip.isEmpty()) bestWinZip = a;
            else if (bestAnyZip.isEmpty()) bestAnyZip = a;
        }
    }
    if (installed()) {
        if (!bestSetup.isEmpty()) return bestSetup;
        return bestExe;
    }
    if (!bestWinZip.isEmpty()) return bestWinZip;
    if (!bestAnyZip.isEmpty()) return bestAnyZip;
    return bestSetup;
}

QUrl Services::noticeFile(QString name)const{
    static const QStringList files={"","README.txt","components.json","Qt/SOURCE.txt"};
    if(!files.contains(name))return {};
    const QString path=QCoreApplication::applicationDirPath()+"/licenses/"+name;
    return QFileInfo::exists(path)?QUrl::fromLocalFile(path):QUrl();
}
QString Services::changelog()const{
    QFile f(":/history.md");if(!f.open(QIODevice::ReadOnly))return {};
    return QString::fromUtf8(f.readAll());
}
bool Services::evaluate(QVariantList list,bool preview){
    info=rules.run("releaseInfo",{list,preview,appVersion()}).toMap();
    const bool newer = info.value("newer").toBool();
    const QString ver = info.value("version").toString();
    if (ver != m_downloadedVersion || !newer) {
        m_downloadedFile.clear();
        m_downloadedVersion.clear();
        m_updatePercent = 0.0;
        m_updateStatus.clear();
        m_updateState = newer ? "available" : "idle";
    }
    release=info.isEmpty()?"未发现可用的版本信息":(newer?"发现新版本  v":"当前已是最新  v")+ver;
    emit changed();return !info.isEmpty();
}
// Informational comparison against the last feed. This does not authenticate
// a publisher, grant permission to install, extract files, or execute anything.
QVariantMap Services::inspectUpdate(QUrl url) const{
    auto reject=[](QString code){return QVariantMap{{"ok",false},{"reason",code}};};
    if(busy()||!info.value("newer").toBool())return reject("NO_UPDATE");
    if(!url.isLocalFile()||!url.host().isEmpty()||url.hasQuery()||url.hasFragment())return reject("LOCAL_ONLY");
    const auto path=QDir::fromNativeSeparators(url.toLocalFile());
    if(!QDir::isAbsolutePath(path)||path.startsWith("//"))return reject("LOCAL_ONLY");
    QFileInfo fi(path);
    if(!fi.isFile()||fi.isSymLink()||fi.isJunction())return reject("INVALID_FILE");
    QVariantMap asset;
    for(const auto &entry:info.value("assets").toList()){
        const auto a=entry.toMap();
        if(a.value("name").toString()!=fi.fileName())continue;
        if(!asset.isEmpty())return reject("AMBIGUOUS");
        asset=a;
    }
    if(asset.isEmpty())return reject("NO_DIGEST");
    const auto length=asset.value("size").toLongLong();
    if(length<=0||fi.size()!=length)return reject("SIZE");
    QFile f(path);
    if(!f.open(QIODevice::ReadOnly))return reject("READ");
    QCryptographicHash h(QCryptographicHash::Sha256);
    if(!h.addData(&f)||f.error()!=QFile::NoError||f.pos()!=length||f.size()!=length)return reject("READ");
    if(h.result().toHex()!=asset.value("sha256").toByteArray())return reject("DIGEST");
    asset["version"]=info.value("version");asset["ok"]=true;
    return asset;
}
void Services::check(bool preview,QString proxy){
    if(busy())return;
    checkedAt=QDateTime::currentDateTime().toString("yyyy-MM-dd HH:mm");
    info.clear();
    m_downloadedFile.clear();
    m_downloadedVersion.clear();
    m_updatePercent = 0.0;
    m_updateStatus.clear();
    proxy=proxy.trimmed();
    QString endpoint="https://api.github.com/repos/haehe/folio/releases?per_page=10";
    if(!isValidHttpsProxy(proxy)){
        m_updateState = "error";
        release="请输入 HTTPS 镜像前缀或留空";emit changed();return;
    }
    m_lastProxy = proxy;
    endpoint = applyProxy(proxy, endpoint);
    QNetworkRequest request{QUrl(endpoint)};
    request.setRawHeader("User-Agent","Tessera/0.8.0");
    request.setTransferTimeout(15000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::NoLessSafeRedirectPolicy);
    auto reply=net.get(request);transfer=reply;m_downloadingUpdate=false;
    m_updateState="checking";release="正在检查更新…";
    connect(reply,&QNetworkReply::readyRead,this,[reply]{
        if(reply->bytesAvailable()>4194304)reply->abort();
    });
    connect(reply,&QNetworkReply::finished,this,[this,reply,preview]{
        reply->deleteLater();
        if(transfer!=reply)return;
        transfer.clear();
        if(!reply->isOpen()||reply->error()||reply->bytesAvailable()>4194304){
            const bool cancelled = reply->error()==QNetworkReply::OperationCanceledError;
            m_updateState = cancelled ? "idle" : "error";
            release=cancelled?"检查已取消或响应过大":"检查未完成  "+reply->errorString();
            emit changed();return;
        }
        const auto list=QJsonDocument::fromJson(reply->readAll());
        if(!list.isArray()){m_updateState="error";release="版本响应格式无效，请检查镜像设置";emit changed();return;}
        if(evaluate(list.array().toVariantList(),preview)&&info["newer"].toBool()){
            emit updateAvailable(info["version"].toString());
            emit session.notice(release+"，可在「偏好设置 → 版本与更新」一键下载更新");
        }
    });
    emit changed();
}
void Services::downloadUpdate(QString proxy){
    if(busy())return;
    const QVariantMap asset = pickUpdateAsset();
    if(asset.isEmpty()){
        m_updateState="error";
        m_updateStatus="当前版本没有可自动下载的匹配安装包";
        emit changed();return;
    }
    proxy = proxy.trimmed();
    if(proxy.isEmpty()) proxy = m_lastProxy;
    if(!isValidHttpsProxy(proxy)){
        m_updateState="error";
        m_updateStatus="请输入有效的 HTTPS 镜像前缀或留空";
        emit changed();return;
    }
    const QString version = info.value("version").toString();
    const QString name = asset.value("name").toString();
    const qint64 expectedSize = asset.value("size").toLongLong();
    const QByteArray expectedSha = asset.value("sha256").toByteArray().toLower();
    const QString rawUrl = asset.value("url").toString();
    const QString finalUrl = applyProxy(proxy, rawUrl);

    const QString baseDir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation) + "/updates/" + version;
    if(!QDir().mkpath(baseDir)){
        m_updateState="error";
        m_updateStatus="无法创建更新缓存目录";
        emit changed();return;
    }
    const QString destPath = baseDir + "/" + name;
    const QString partPath = destPath + ".part";
    // Reuse already-downloaded and verified package if present.
    if(QFileInfo::exists(destPath) && verifyFileDigest(destPath, expectedSize, expectedSha)){
        m_downloadedFile = destPath;
        m_downloadedVersion = version;
        m_updatePercent = 1.0;
        m_updateState = "ready";
        m_updateStatus = "已就绪并完成 SHA-256 校验，点击「立即重启并安装」完成升级";
        emit changed();return;
    }

    auto file = std::make_shared<QFile>(partPath);
    if(!file->open(QIODevice::WriteOnly | QIODevice::Truncate)){
        m_updateState="error";
        m_updateStatus="无法写入更新缓存文件";
        emit changed();return;
    }
    QNetworkRequest request{QUrl(finalUrl)};
    request.setRawHeader("User-Agent","Tessera/0.8.0");
    request.setTransferTimeout(120000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::NoLessSafeRedirectPolicy);

    auto reply = net.get(request);
    transfer = reply;
    m_downloadingUpdate = true;
    m_updateState = "downloading";
    m_updatePercent = 0.0;
    m_updateStatus = QString("正在下载 %1 …").arg(name);
    auto hash = std::make_shared<QCryptographicHash>(QCryptographicHash::Sha256);
    constexpr qint64 kMaxPackageBytes = 600LL * 1024 * 1024;
    auto failedWrite = std::make_shared<bool>(false);
    auto drain = [reply, file, hash, failedWrite]{
        while(reply->bytesAvailable()>0){
            const auto bytes = reply->read(1024*1024);
            if(bytes.isEmpty() || file->pos()+bytes.size()>kMaxPackageBytes || file->write(bytes)!=bytes.size()){
                *failedWrite = true;
                return false;
            }
            hash->addData(bytes);
        }
        return true;
    };
    connect(reply,&QNetworkReply::readyRead,this,[drain,reply]{if(!drain())reply->abort();});
    connect(reply,&QNetworkReply::downloadProgress,this,[this,reply,name,expectedSize](qint64 got,qint64 total){
        if(transfer!=reply)return;
        const qint64 denom = total > 0 ? total : expectedSize;
        if(denom > 0){
            m_updatePercent = qBound(0.0, double(got) / double(denom), 1.0);
            m_updateStatus = QString("正在下载 %1  %2 / %3 MB (%4%)")
                .arg(name)
                .arg(double(got)/1048576.0, 0, 'f', 1)
                .arg(double(denom)/1048576.0, 0, 'f', 1)
                .arg(qRound(m_updatePercent * 100.0));
        } else {
            m_updateStatus = QString("正在下载 %1  %2 MB").arg(name).arg(double(got)/1048576.0, 0, 'f', 1);
        }
        emit changed();
    });
    connect(reply,&QNetworkReply::finished,this,[this,reply,drain,file,hash,failedWrite,partPath,destPath,version,expectedSize,expectedSha]{
        reply->deleteLater();
        if(transfer!=reply)return;
        transfer.clear();
        m_downloadingUpdate = false;
        const bool ok = !reply->error() && !*failedWrite && drain() && file->flush();
        const qint64 actualSize = file->pos();
        file->close();
        if(!ok){
            QFile::remove(partPath);
            const bool cancelled = reply->error()==QNetworkReply::OperationCanceledError;
            m_updateState = cancelled ? "available" : "error";
            m_updatePercent = 0.0;
            m_updateStatus = cancelled ? "已取消下载" : ("下载未完成：" + reply->errorString());
            emit changed();return;
        }
        m_updateState = "verifying";
        m_updateStatus = "正在校验 SHA-256 摘要…";
        emit changed();
        if(actualSize != expectedSize || hash->result().toHex().toLower() != expectedSha){
            QFile::remove(partPath);
            m_updateState = "error";
            m_updatePercent = 0.0;
            m_updateStatus = "安装包校验失败，已自动清理并保留当前版本";
            emit changed();return;
        }
        QFile::remove(destPath);
        if(!QFile::rename(partPath, destPath)){
            QFile::remove(partPath);
            m_updateState = "error";
            m_updateStatus = "无法保存校验通过的安装包";
            emit changed();return;
        }
        m_downloadedFile = destPath;
        m_downloadedVersion = version;
        m_updatePercent = 1.0;
        m_updateState = "ready";
        m_updateStatus = "已下载并完成 SHA-256 校验，点击「立即重启并安装」完成升级";
        emit session.notice(QString("新版本 v%1 已下载校验完成，可一键重启安装").arg(version));
        emit changed();
    });
    emit changed();
}
bool Services::installDownloadedUpdate(){
    if(m_updateState != "ready" || m_downloadedFile.isEmpty() || !QFileInfo::exists(m_downloadedFile))
        return false;
    const QVariantMap asset = pickUpdateAsset();
    if(asset.isEmpty() || !verifyFileDigest(m_downloadedFile, asset.value("size").toLongLong(), asset.value("sha256").toByteArray())){
        m_updateState = "error";
        m_updateStatus = "安装包校验未通过，请重新下载";
        emit changed();
        return false;
    }
    const QString lower = m_downloadedFile.toLower();
    if(lower.endsWith(".exe")){
        const QStringList args{"/SP-", "/SILENT", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", "/FORCECLOSEAPPLICATIONS"};
        if(!QProcess::startDetached(QDir::toNativeSeparators(m_downloadedFile), args)){
            m_updateState = "error";
            m_updateStatus = "无法启动安装程序，请打开下载目录手动安装";
            emit changed();
            return false;
        }
        QTimer::singleShot(250, qApp, &QCoreApplication::quit);
        return true;
    }
    if(lower.endsWith(".zip")){
        const qint64 pid = QCoreApplication::applicationPid();
        const QString tempDir = QStandardPaths::writableLocation(QStandardPaths::TempLocation);
        const QString scriptPath = tempDir + QString("/tessera-apply-update-%1.ps1").arg(pid);
        const QString zipNative = QDir::toNativeSeparators(m_downloadedFile).replace('\'', "''");
        const QString appDirNative = QDir::toNativeSeparators(QCoreApplication::applicationDirPath()).replace('\'', "''");
        const QString extractDir = QDir::toNativeSeparators(tempDir + QString("/tessera-upd-%1").arg(pid)).replace('\'', "''");
        const QString script = QString(
            "$ErrorActionPreference = 'Stop'\n"
            "$targetPid = %1\n"
            "$zipPath = '%2'\n"
            "$appDir = '%3'\n"
            "$extractDir = '%4'\n"
            "for ($i = 0; $i -lt 60; $i++) {\n"
            "    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }\n"
            "    Start-Sleep -Milliseconds 500\n"
            "}\n"
            "if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }\n"
            "Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force\n"
            "$exe = Get-ChildItem -LiteralPath $extractDir -Recurse -Include 'Tessera.exe','Folio.exe' -File | Select-Object -First 1\n"
            "if (-not $exe) { throw 'Executable not found in update archive' }\n"
            "$srcRoot = $exe.Directory.FullName\n"
            "Get-ChildItem -LiteralPath $srcRoot -Force | ForEach-Object {\n"
            "    if ($_.Name -ieq 'profile' -or $_.Name -ieq 'Sample') { return }\n"
            "    if (-not $_.PSIsContainer -and ($_.Extension -ieq '.ini' -or $_.Extension -ieq '.log')) { return }\n"
            "    $dest = Join-Path $appDir $_.Name\n"
            "    Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse -Force\n"
            "}\n"
            "$launch = Join-Path $appDir $exe.Name\n"
            "Start-Process -FilePath $launch -WorkingDirectory $appDir\n"
            "Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue\n"
            "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue\n"
        ).arg(pid).arg(zipNative, appDirNative, extractDir);
        QFile sf(scriptPath);
        if(!sf.open(QIODevice::WriteOnly | QIODevice::Truncate)){
            m_updateState = "error";
            m_updateStatus = "无法创建便携版更新脚本";
            emit changed();
            return false;
        }
        // Write UTF-8 with BOM so Windows PowerShell 5.1 reads non-ASCII paths properly.
        sf.write("\xEF\xBB\xBF", 3);
        sf.write(script.toUtf8());
        sf.close();
        const QStringList args{"-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", QDir::toNativeSeparators(scriptPath)};
        if(!QProcess::startDetached("powershell.exe", args)){
            m_updateState = "error";
            m_updateStatus = "无法启动便携版更新器";
            emit changed();
            return false;
        }
        QTimer::singleShot(250, qApp, &QCoreApplication::quit);
        return true;
    }
    return false;
}
void Services::cancel(){
    if(transfer){
        transfer->abort();
    }
}
void Services::fetch(bool useMirror){
    if(!worker()||busy())return;
    mirror=useMirror;
    if(outputDir.isEmpty())outputDir=QCoreApplication::applicationDirPath()+"/profile/models/1cef9f0";
    const auto parent=QFileInfo(outputDir).absolutePath();
    if(!QDir().mkpath(parent)||QFileInfo(parent).isSymLink()||QFileInfo(parent).isJunction()){
        progress="模型保存目录不可用";emit changed();return;
    }
    staging=std::make_unique<QTemporaryDir>(parent+"/.folio-model-XXXXXX");
    if(!staging->isValid()){progress="无法暂存模型文件";emit changed();return;}
    chosenAtStart=session.property("modelFolder").toString();
    download(0);
}
void Services::download(int i){
    const QStringList files{"encoder_model.onnx","decoder_model.onnx","tokenizer.json"};
    const QStringList hashes{"080a3f660f08bc9ebcacdd96e34be6b6400f8c7e62d7cd0dd8251badc37f610b",
        "917deb98e91a0453c5f234f58a0f32f9fb037de8527c7eb4ed394daf9e692f2a",
        "4ffbeb2143e6a38324bb6111b7a8109530d38a076a8439aa5777535f0a32758a"};
    if(i>=files.size()){
        // Expose the three verified files together. A retry may not replace
        // a previously working model or change a newer manual selection.
        auto dir=outputDir;
        if(QFileInfo::exists(dir))dir+="-"+folio::uid("").left(10);
        if(!QDir().rename(staging->path(),dir)){
            staging.reset();progress="模型校验通过，但无法完成目录写入";emit changed();return;
        }
        staging->setAutoRemove(false);staging.reset();
        const bool activate=session.property("modelFolder").toString()==chosenAtStart&&!session.queued();
        progress=activate&&session.chooseModel(QUrl::fromLocalFile(dir))?"校验通过，已启用":"下载完成，可手动选择 "+dir;
        emit changed();return;
    }
    const QString host=mirror?"https://hf-mirror.com":"https://huggingface.co";
    QNetworkRequest request{QUrl(host+"/breezedeus/pix2text-mfr-1.5/resolve/1cef9f0bdcd6a4c63df7de1311fb0894593340cc/"+files[i])};
    request.setTransferTimeout(60000);
    auto file=std::make_shared<QFile>(staging->filePath(files[i]));
    if(!file->open(QIODevice::WriteOnly|QIODevice::NewOnly)){
        staging.reset();progress="无法写入模型文件";emit changed();return;
    }
    auto reply=net.get(request);transfer=reply;progress="正在下载 "+files[i];
    auto hash=std::make_shared<QCryptographicHash>(QCryptographicHash::Sha256);
    auto drain=[reply,file,hash]{
        while(reply->bytesAvailable()>0){
            const auto bytes=reply->read(1024*1024);
            if(bytes.isEmpty()||file->pos()+bytes.size()>400*1024*1024||file->write(bytes)!=bytes.size())return false;
            hash->addData(bytes);
        }
        return true;
    };
    connect(reply,&QNetworkReply::readyRead,this,[drain,reply]{if(!drain())reply->abort();});
    connect(reply,&QNetworkReply::downloadProgress,this,[this,reply,files,i](qint64 n,qint64){
        if(transfer!=reply)return;
        progress=QString("%1 / 3   %2   %3 MB").arg(i+1).arg(files[i]).arg(n/1048576);emit changed();
    });
    connect(reply,&QNetworkReply::finished,this,[this,reply,drain,file,hash,hashes,i]{
        reply->deleteLater();
        if(transfer!=reply)return;
        transfer.clear();
        const auto ok=!reply->error()&&drain()&&file->flush();
        file->close();
        if(!ok||hash->result().toHex()!=hashes[i].toLatin1()){
            staging.reset();
            progress=ok?"模型校验失败，保留原配置":"下载未完成，保留原配置  "+reply->errorString();
            emit changed();return;
        }
        download(i+1);
    });
    emit changed();
}
