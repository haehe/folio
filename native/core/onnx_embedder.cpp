#include "onnx_embedder.h"
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLibrary>
#include <QMutexLocker>
#include <QRegularExpression>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>

#ifdef FOLIO_HAS_ORT_HEADERS
#define ORT_API_MANUAL_INIT
#include <onnxruntime_c_api.h>
#endif

namespace folio {

// ============================================================================
// Unigram SentencePiece Tokenizer (XLM-RoBERTa / multilingual-e5-small)
// ============================================================================

bool UnigramTokenizer::loadFromFile(const QString &tokenizerJsonPath, QString *errorOut) {
    loaded = false;
    vocab.clear();
    maxPieceLen = 1;
    bosId = 0; padId = 1; eosId = 2; unkId = 3;

    QFile f(tokenizerJsonPath);
    if (!f.open(QIODevice::ReadOnly)) {
        if (errorOut) *errorOut = QStringLiteral("无法打开分词词表：%1").arg(tokenizerJsonPath);
        return false;
    }
    const QByteArray bytes = f.readAll();
    QJsonParseError perr{};
    const auto doc = QJsonDocument::fromJson(bytes, &perr);
    if (perr.error != QJsonParseError::NoError || !doc.isObject()) {
        if (errorOut) *errorOut = QStringLiteral("分词词表 JSON 解析失败：%1").arg(perr.errorString());
        return false;
    }

    const auto root = doc.object();
    const auto model = root.value(QStringLiteral("model")).toObject();
    const int jsonUnk = model.value(QStringLiteral("unk_id")).toInt(3);
    unkId = jsonUnk;

    const auto vocabArr = model.value(QStringLiteral("vocab")).toArray();
    if (vocabArr.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("分词词表 model.vocab 为空");
        return false;
    }

    vocab.reserve(vocabArr.size() + 16);
    for (int i = 0; i < vocabArr.size(); ++i) {
        const auto item = vocabArr[i];
        if (!item.isArray()) continue;
        const auto pair = item.toArray();
        if (pair.size() < 2) continue;
        const QString piece = pair[0].toString();
        const float score = static_cast<float>(pair[1].toDouble(-20.0));
        if (piece.isEmpty()) continue;
        // Keep highest score if duplicate piece somehow appears
        auto it = vocab.constFind(piece);
        if (it == vocab.constEnd() || score > it->score) {
            vocab.insert(piece, PieceEntry{static_cast<int32_t>(i), score});
            if (piece.size() > maxPieceLen) maxPieceLen = piece.size();
        }
        if (piece == QLatin1String("<s>")) bosId = i;
        else if (piece == QLatin1String("<pad>")) padId = i;
        else if (piece == QLatin1String("</s>")) eosId = i;
        else if (piece == QLatin1String("<unk>")) unkId = i;
    }

    for (const auto &av : root.value(QStringLiteral("added_tokens")).toArray()) {
        if (!av.isObject()) continue;
        const auto ao = av.toObject();
        const QString content = ao.value(QStringLiteral("content")).toString();
        const int id = ao.value(QStringLiteral("id")).toInt(-1);
        if (id < 0) continue;
        if (content == QLatin1String("<s>")) bosId = id;
        else if (content == QLatin1String("<pad>")) padId = id;
        else if (content == QLatin1String("</s>")) eosId = id;
        else if (content == QLatin1String("<unk>")) unkId = id;
    }

    maxPieceLen = std::min(maxPieceLen, 32);
    loaded = !vocab.isEmpty();
    return loaded;
}

std::vector<int64_t> UnigramTokenizer::encode(const QString &text, int maxSeqLen) const {
    const int cap = std::max(8, maxSeqLen);
    if (!loaded) return {bosId, eosId};

    // SentencePiece Metaspace normalization: collapse whitespace -> single U+2581 ('▁'), prepend '▁'.
    QString norm = text.simplified();
    if (norm.isEmpty()) return {bosId, eosId};
    static const QChar kMeta(0x2581);
    norm.replace(QLatin1Char(' '), kMeta);
    if (norm.front() != kMeta) norm.prepend(kMeta);

    // Build UTF-16 boundary offsets so we never split surrogate pairs mid-character.
    const int n = norm.size();
    constexpr float kNegInf = -1e30f;
    constexpr float kUnkPenalty = -100.0f;

    std::vector<float> bestScore(static_cast<size_t>(n + 1), kNegInf);
    std::vector<int> bestPrev(static_cast<size_t>(n + 1), -1);
    std::vector<int32_t> bestTok(static_cast<size_t>(n + 1), unkId);
    bestScore[0] = 0.0f;

    // Limit DP window on very long passages to keep latency under ~1ms.
    const int workLen = std::min(n, cap * 8);

    for (int i = 0; i < workLen; ++i) {
        if (bestScore[static_cast<size_t>(i)] <= kNegInf * 0.5f) continue;
        // Handle surrogate pair as a single step
        int stepEnd = i + 1;
        if (norm[i].isHighSurrogate() && i + 1 < workLen && norm[i + 1].isLowSurrogate()) {
            stepEnd = i + 2;
        }
        bool matchedAny = false;
        const int maxJ = std::min(workLen, i + maxPieceLen);
        for (int j = stepEnd; j <= maxJ; ++j) {
            if (j < workLen && norm[j].isLowSurrogate()) continue;
            const QStringView sub = QStringView(norm).mid(i, j - i);
            auto it = vocab.constFind(sub.toString());
            if (it == vocab.constEnd()) continue;
            matchedAny = true;
            const float cand = bestScore[static_cast<size_t>(i)] + it->score;
            if (cand > bestScore[static_cast<size_t>(j)]) {
                bestScore[static_cast<size_t>(j)] = cand;
                bestPrev[static_cast<size_t>(j)] = i;
                bestTok[static_cast<size_t>(j)] = it->id;
            }
        }
        // Fallback single codepoint as <unk>
        if (!matchedAny) {
            const float cand = bestScore[static_cast<size_t>(i)] + kUnkPenalty;
            if (cand > bestScore[static_cast<size_t>(stepEnd)]) {
                bestScore[static_cast<size_t>(stepEnd)] = cand;
                bestPrev[static_cast<size_t>(stepEnd)] = i;
                bestTok[static_cast<size_t>(stepEnd)] = unkId;
            }
        }
    }

    std::vector<int64_t> pieces;
    int pos = workLen;
    while (pos > 0 && bestPrev[static_cast<size_t>(pos)] >= 0) {
        pieces.push_back(bestTok[static_cast<size_t>(pos)]);
        pos = bestPrev[static_cast<size_t>(pos)];
    }
    std::reverse(pieces.begin(), pieces.end());

    // Merge consecutive <unk> tokens like SentencePiece does.
    std::vector<int64_t> merged;
    merged.reserve(std::min<size_t>(pieces.size() + 2, static_cast<size_t>(cap)));
    merged.push_back(bosId);
    int32_t prev = -1;
    for (int64_t id : pieces) {
        if (static_cast<int>(merged.size()) >= cap - 1) break;
        if (id == unkId && prev == unkId) continue;
        merged.push_back(id);
        prev = static_cast<int32_t>(id);
    }
    merged.push_back(eosId);
    return merged;
}

// ============================================================================
// Dynamic ONNX Runtime C API Embedder
// ============================================================================

struct OnnxEmbedder::Impl {
    UnigramTokenizer tokenizer;
    QLibrary ortLib;
    bool ready = false;
    int hiddenDims = 384;
    QString id = QStringLiteral("multilingual-e5-small-int8");
    QString dir;
    QString status = QStringLiteral("未初始化");

#ifdef FOLIO_HAS_ORT_HEADERS
    const OrtApi *api = nullptr;
    OrtEnv *env = nullptr;
    OrtSessionOptions *opts = nullptr;
    OrtSession *session = nullptr;
    OrtMemoryInfo *memInfo = nullptr;
    std::vector<std::string> inputNames;
    std::string outputName;
    bool hasTokenTypeIds = false;
    bool hasAttentionMask = false;

    void releaseOrt() {
        if (api) {
            if (memInfo) { api->ReleaseMemoryInfo(memInfo); memInfo = nullptr; }
            if (session) { api->ReleaseSession(session); session = nullptr; }
            if (opts) { api->ReleaseSessionOptions(opts); opts = nullptr; }
            if (env) { api->ReleaseEnv(env); env = nullptr; }
        }
        api = nullptr;
        ready = false;
    }

    ~Impl() { releaseOrt(); }
#endif
};

OnnxEmbedder::OnnxEmbedder() : d(std::make_unique<Impl>()) {}
OnnxEmbedder::~OnnxEmbedder() = default;

bool OnnxEmbedder::isAvailable() const {
    QMutexLocker lk(&mutex);
    return d->ready;
}

int OnnxEmbedder::dims() const {
    QMutexLocker lk(&mutex);
    return d->hiddenDims;
}

QString OnnxEmbedder::modelId() const {
    QMutexLocker lk(&mutex);
    return d->id;
}

QString OnnxEmbedder::modelDir() const {
    QMutexLocker lk(&mutex);
    return d->dir;
}

QString OnnxEmbedder::statusMessage() const {
    QMutexLocker lk(&mutex);
    return d->status;
}

bool OnnxEmbedder::initialize(const QString &explicitDir) {
    QMutexLocker lk(&mutex);
#ifndef FOLIO_HAS_ORT_HEADERS
    Q_UNUSED(explicitDir);
    d->ready = false;
    d->status = QStringLiteral("当前构建未包含 ONNX Runtime 头文件");
    return false;
#else
    d->releaseOrt();

    QStringList candidates;
    if (!explicitDir.trimmed().isEmpty()) candidates << QDir::cleanPath(explicitDir);
    const QString appDir = QCoreApplication::applicationDirPath();
    candidates << (appDir + QStringLiteral("/embed"))
               << (appDir + QStringLiteral("/models/embed"))
               << appDir;

    QString foundDir;
    QString foundModel;
    QString foundTok;
    QString foundDll;
    for (const auto &c : candidates) {
        const QString modelPath = c + QStringLiteral("/model_quantized.onnx");
        const QString tokPath = c + QStringLiteral("/tokenizer.json");
        const QString dllPath = c + QStringLiteral("/onnxruntime.dll");
        if (QFileInfo::exists(modelPath) && QFileInfo::exists(tokPath) && QFileInfo::exists(dllPath)) {
            foundDir = c;
            foundModel = modelPath;
            foundTok = tokPath;
            foundDll = dllPath;
            break;
        }
    }
    if (foundDir.isEmpty()) {
        d->status = QStringLiteral("未找到离线向量模型目录（需 embed/onnxruntime.dll、model_quantized.onnx、tokenizer.json）");
        return false;
    }

    QString tokErr;
    if (!d->tokenizer.loadFromFile(foundTok, &tokErr)) {
        d->status = tokErr;
        return false;
    }

    d->ortLib.setFileName(foundDll);
    if (!d->ortLib.load()) {
        d->status = QStringLiteral("加载 onnxruntime.dll 失败：%1").arg(d->ortLib.errorString());
        return false;
    }

    auto getBase = reinterpret_cast<const OrtApiBase *(ORT_API_CALL *)(void)>(d->ortLib.resolve("OrtGetApiBase"));
    if (!getBase) {
        d->status = QStringLiteral("onnxruntime.dll 缺少 OrtGetApiBase 入口");
        return false;
    }
    const OrtApiBase *base = getBase();
    const OrtApi *api = base ? base->GetApi(ORT_API_VERSION) : nullptr;
    if (!api) {
        // Fallback through widely supported ORT C API versions
        for (uint32_t ver : {21u, 20u, 19u, 18u, 17u}) {
            if (base && (api = base->GetApi(ver))) break;
        }
    }
    if (!api) {
        d->status = QStringLiteral("ONNX Runtime C API 版本不兼容");
        return false;
    }
    d->api = api;

    auto check = [&](OrtStatus *st, const QString &stage) -> bool {
        if (!st) return true;
        const char *msg = api->GetErrorMessage(st);
        d->status = QStringLiteral("%1：%2").arg(stage, QString::fromUtf8(msg ? msg : "unknown"));
        api->ReleaseStatus(st);
        d->releaseOrt();
        return false;
    };

    if (!check(api->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "TesseraEmbed", &d->env), QStringLiteral("创建 OrtEnv 失败"))) return false;
    if (!check(api->CreateSessionOptions(&d->opts), QStringLiteral("创建 SessionOptions 失败"))) return false;
    (void)api->SetIntraOpNumThreads(d->opts, 4);
    (void)api->SetInterOpNumThreads(d->opts, 1);
    (void)api->SetSessionGraphOptimizationLevel(d->opts, ORT_ENABLE_ALL);

#ifdef Q_OS_WIN
    const std::wstring wPath = QDir::toNativeSeparators(foundModel).toStdWString();
    if (!check(api->CreateSession(d->env, wPath.c_str(), d->opts, &d->session), QStringLiteral("加载模型失败"))) return false;
#else
    const QByteArray u8Path = QFile::encodeName(foundModel);
    if (!check(api->CreateSession(d->env, u8Path.constData(), d->opts, &d->session), QStringLiteral("加载模型失败"))) return false;
#endif
    if (!check(api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &d->memInfo), QStringLiteral("创建 MemoryInfo 失败"))) return false;

    OrtAllocator *alloc = nullptr;
    if (!check(api->GetAllocatorWithDefaultOptions(&alloc), QStringLiteral("获取 Allocator 失败"))) return false;

    size_t inCount = 0;
    if (!check(api->SessionGetInputCount(d->session, &inCount), QStringLiteral("读取输入数失败"))) return false;
    d->inputNames.clear();
    d->hasAttentionMask = false;
    d->hasTokenTypeIds = false;
    for (size_t i = 0; i < inCount; ++i) {
        char *name = nullptr;
        if (check(api->SessionGetInputName(d->session, i, alloc, &name), QStringLiteral("读取输入名失败")) && name) {
            std::string s(name);
            (void)alloc->Free(alloc, name);
            if (s == "attention_mask") d->hasAttentionMask = true;
            else if (s == "token_type_ids") d->hasTokenTypeIds = true;
            d->inputNames.push_back(std::move(s));
        }
    }

    char *outName = nullptr;
    if (!check(api->SessionGetOutputName(d->session, 0, alloc, &outName), QStringLiteral("读取输出名失败"))) return false;
    if (outName) {
        d->outputName = outName;
        (void)alloc->Free(alloc, outName);
    }

    d->dir = foundDir;
    d->hiddenDims = 384;
    d->ready = true;
    d->status = QStringLiteral("就绪 · multilingual-e5-small INT8（384 维，离线 0 Token）");
    return true;
#endif
}

QByteArray OnnxEmbedder::embedRaw(const QString &text, int maxSeqLen) const {
    QMutexLocker lk(&mutex);
#ifndef FOLIO_HAS_ORT_HEADERS
    Q_UNUSED(text); Q_UNUSED(maxSeqLen);
    return {};
#else
    if (!d->ready || !d->api || !d->session) return {};
    const auto ids = d->tokenizer.encode(text, maxSeqLen);
    if (ids.size() < 2) return {};
    const int64_t seqLen = static_cast<int64_t>(ids.size());
    std::vector<int64_t> mask(ids.size(), 1);
    std::vector<int64_t> typeIds(ids.size(), 0);
    std::vector<int64_t> mutableIds = ids;
    int64_t shape[2] = {1, seqLen};

    OrtValue *idTensor = nullptr;
    OrtValue *maskTensor = nullptr;
    OrtValue *typeTensor = nullptr;
    OrtValue *outTensor = nullptr;
    auto cleanup = [&]() {
        if (outTensor) d->api->ReleaseValue(outTensor);
        if (typeTensor) d->api->ReleaseValue(typeTensor);
        if (maskTensor) d->api->ReleaseValue(maskTensor);
        if (idTensor) d->api->ReleaseValue(idTensor);
    };

    OrtStatus *st = d->api->CreateTensorWithDataAsOrtValue(
        d->memInfo, mutableIds.data(), mutableIds.size() * sizeof(int64_t), shape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &idTensor);
    if (st) { d->api->ReleaseStatus(st); cleanup(); return {}; }

    if (d->hasAttentionMask) {
        st = d->api->CreateTensorWithDataAsOrtValue(
            d->memInfo, mask.data(), mask.size() * sizeof(int64_t), shape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &maskTensor);
        if (st) { d->api->ReleaseStatus(st); cleanup(); return {}; }
    }
    if (d->hasTokenTypeIds) {
        st = d->api->CreateTensorWithDataAsOrtValue(
            d->memInfo, typeIds.data(), typeIds.size() * sizeof(int64_t), shape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &typeTensor);
        if (st) { d->api->ReleaseStatus(st); cleanup(); return {}; }
    }

    std::vector<const char *> inNamePtrs;
    std::vector<const OrtValue *> inValPtrs;
    for (const auto &nm : d->inputNames) {
        inNamePtrs.push_back(nm.c_str());
        if (nm == "input_ids") inValPtrs.push_back(idTensor);
        else if (nm == "attention_mask") inValPtrs.push_back(maskTensor);
        else if (nm == "token_type_ids") inValPtrs.push_back(typeTensor);
        else inValPtrs.push_back(idTensor);
    }
    const char *outPtrs[1] = {d->outputName.c_str()};
    st = d->api->Run(d->session, nullptr, inNamePtrs.data(), inValPtrs.data(), inValPtrs.size(), outPtrs, 1, &outTensor);
    if (st || !outTensor) {
        if (st) d->api->ReleaseStatus(st);
        cleanup();
        return {};
    }

    OrtTensorTypeAndShapeInfo *info = nullptr;
    st = d->api->GetTensorTypeAndShape(outTensor, &info);
    if (st || !info) {
        if (st) d->api->ReleaseStatus(st);
        cleanup();
        return {};
    }
    size_t rank = 0;
    (void)d->api->GetDimensionsCount(info, &rank);
    std::vector<int64_t> outDims(rank, 0);
    (void)d->api->GetDimensions(info, outDims.data(), rank);
    d->api->ReleaseTensorTypeAndShapeInfo(info);

    float *data = nullptr;
    st = d->api->GetTensorMutableData(outTensor, reinterpret_cast<void **>(&data));
    if (st || !data || rank < 2) {
        if (st) d->api->ReleaseStatus(st);
        cleanup();
        return {};
    }

    std::vector<float> pooled;
    if (rank == 3) {
        const int64_t outSeq = outDims[1];
        const int64_t hDim = outDims[2];
        if (outSeq <= 0 || hDim <= 0) { cleanup(); return {}; }
        pooled.assign(static_cast<size_t>(hDim), 0.0f);
        const int64_t validSeq = std::min(outSeq, seqLen);
        float denom = 0.0f;
        for (int64_t t = 0; t < validSeq; ++t) {
            if (mask[static_cast<size_t>(t)] == 0) continue;
            const float *row = data + t * hDim;
            for (int64_t j = 0; j < hDim; ++j) pooled[static_cast<size_t>(j)] += row[j];
            denom += 1.0f;
        }
        if (denom > 0.0f) {
            for (float &v : pooled) v /= denom;
        }
        d->hiddenDims = static_cast<int>(hDim);
    } else {
        const int64_t hDim = outDims[rank - 1];
        if (hDim <= 0) { cleanup(); return {}; }
        pooled.assign(data, data + hDim);
        d->hiddenDims = static_cast<int>(hDim);
    }

    cleanup();

    // L2 normalize so dot product == cosine similarity.
    double normSq = 0.0;
    for (float v : pooled) normSq += static_cast<double>(v) * static_cast<double>(v);
    const double norm = std::sqrt(normSq);
    if (norm <= 1e-12) return {};
    for (float &v : pooled) v = static_cast<float>(static_cast<double>(v) / norm);

    QByteArray blob(static_cast<int>(pooled.size() * sizeof(float)), Qt::Uninitialized);
    std::memcpy(blob.data(), pooled.data(), pooled.size() * sizeof(float));
    return blob;
#endif
}

QByteArray OnnxEmbedder::embedPassage(const QString &title, const QString &body, int maxSeqLen) const {
    QString cleanBody = body;
    static const QRegularExpression commentRe(R"(<!--[\s\S]*?-->)");
    static const QRegularExpression imgRe(R"(!\[[^\]]*\]\([^)]*\))");
    static const QRegularExpression linkAliasRe(R"(\[\[[^\]|]+\|([^\]]+)\]\])");
    static const QRegularExpression linkSimpleRe(R"(\[\[([^\]]+)\]\])");
    static const QRegularExpression emptySheetHdrRe(
        R"(^\s*-\s*(define|describe|component|pro&con|explain|use|extral|extra|定义|描述|组成|优缺点|解释|应用|扩展)\s*$)",
        QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression bulletLeadRe(R"(^\s*[-*+]\s*)");
    cleanBody.remove(commentRe);
    cleanBody.remove(imgRe);
    cleanBody.replace(linkAliasRe, QStringLiteral("\\1"));
    cleanBody.replace(linkSimpleRe, QStringLiteral("\\1"));

    QStringList meaningfulLines;
    const QStringList rawLines = cleanBody.split(QLatin1Char('\n'));
    meaningfulLines.reserve(rawLines.size());
    for (const QString &ln : rawLines) {
        const QString trimmed = ln.trimmed();
        if (trimmed.isEmpty() || trimmed == QLatin1String("-")) continue;
        if (emptySheetHdrRe.match(trimmed).hasMatch()) continue;
        QString s = trimmed;
        s.remove(bulletLeadRe);
        s = s.trimmed();
        if (!s.isEmpty()) meaningfulLines.append(s);
    }
    cleanBody = meaningfulLines.join(QLatin1Char(' ')).simplified().left(900);
    const QString text = title.trimmed().isEmpty()
        ? (QStringLiteral("passage: ") + cleanBody)
        : (cleanBody.isEmpty()
               ? QStringLiteral("passage: %1").arg(title.trimmed())
               : QStringLiteral("passage: %1. %2").arg(title.trimmed(), cleanBody));
    return embedRaw(text, maxSeqLen);
}

QByteArray OnnxEmbedder::embedQuery(const QString &query, int maxSeqLen) const {
    const QString q = query.simplified();
    if (q.isEmpty()) return {};
    return embedRaw(QStringLiteral("query: ") + q, maxSeqLen);
}

} // namespace folio
