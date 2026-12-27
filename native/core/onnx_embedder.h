#pragma once
#include <QByteArray>
#include <QHash>
#include <QMutex>
#include <QString>
#include <QStringList>
#include <cstdint>
#include <memory>
#include <vector>

namespace folio {

// Pure C++20 Unigram SentencePiece tokenizer parsed from HuggingFace `tokenizer.json`
// (tailored for multilingual-e5-small / XLM-RoBERTa models, zero external deps).
class UnigramTokenizer {
    struct PieceEntry {
        int32_t id = 0;
        float score = -100.0f;
    };
    QHash<QString, PieceEntry> vocab;
    int32_t bosId = 0; // <s>
    int32_t padId = 1; // <pad>
    int32_t eosId = 2; // </s>
    int32_t unkId = 3; // <unk>
    int maxPieceLen = 1;
    bool loaded = false;

public:
    bool loadFromFile(const QString &tokenizerJsonPath, QString *errorOut = nullptr);
    bool isLoaded() const { return loaded; }
    int vocabSize() const { return vocab.size(); }
    int32_t padTokenId() const { return padId; }
    std::vector<int64_t> encode(const QString &text, int maxSeqLen = 256) const;
};

// Dynamic-loaded offline ONNX Runtime embedding engine (multilingual-e5-small INT8, 384 dims).
// - Resolves onnxruntime.dll via QLibrary at runtime; never statically links any .lib.
// - Gracefully reports available() == false when runtime DLL or model files are absent.
// - Thread-safe inference guarded by QMutex; outputs IEEE-754 little-endian float32 BLOB
//   directly compatible with AiStore::putEmbedding() and AiStore::searchCosine().
class OnnxEmbedder {
    struct Impl;
    std::unique_ptr<Impl> d;
    mutable QMutex mutex;

public:
    OnnxEmbedder();
    ~OnnxEmbedder();

    OnnxEmbedder(const OnnxEmbedder &) = delete;
    OnnxEmbedder &operator=(const OnnxEmbedder &) = delete;

    // Searches explicitDir (if given), then <appDir>/embed, <appDir>/models/embed, <appDir>.
    bool initialize(const QString &explicitDir = {});
    bool isAvailable() const;
    int dims() const;
    QString modelId() const;
    QString modelDir() const;
    QString statusMessage() const;

    // Returns dims * 4 bytes of L2-normalized float32 vector, or empty QByteArray on failure.
    QByteArray embedRaw(const QString &text, int maxSeqLen = 256) const;
    QByteArray embedPassage(const QString &title, const QString &body, int maxSeqLen = 256) const;
    QByteArray embedQuery(const QString &query, int maxSeqLen = 128) const;
};

} // namespace folio
