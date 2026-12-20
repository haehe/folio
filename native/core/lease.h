#pragma once
#include <QDir>

namespace folio::detail {
// Internal .chenxi writer lease, also used by the contention test.
class Lease {
    QDir dir;
    QString owner;
public:
    explicit Lease(QDir root);
    ~Lease();
    Lease(const Lease &)=delete;
    Lease &operator=(const Lease &)=delete;
};
}
