// myHAPLY_SCENARIOS_v2.h - the haptic interaction equations of the lab, written with Eigen so the code reads
// like the maths. Read this file next to the "Learn" and "Play" tabs of the lab page.
// v2 adds scenario 4, PATH: a curve to trace (line, sine wave or circle) with a wall around it, used by the
// path-tracking portal (docs/track.html). Scenarios 1-3 are unchanged from myHAPLY_SCENARIOS.h.
//
//   x  cursor position (m)          v  cursor velocity (m/s)          F  force sent to the device (N)
//   x_d target point (m)            R  orientation of the target frame (rotation matrix, from roll-pitch-yaw)
//   K = diag(kx, ky, kz)  stiffness (N/m)      B = diag(bx, by, bz)  damping (N s/m)   both along the target frame
//
// 1. IMPEDANCE (spring + damper), written in the target frame and rotated back into the device frame:
//
//        e = R^T (x_d - x)          position error, seen from the target frame
//        u = R^T v                  velocity, seen from the target frame
//        F = R ( K e - B u )
//
//    One equation, many behaviours - only K and B change:
//        spring to a point   K = diag(k, k, k)      pulls x towards x_d along every direction
//        line guide          K = diag(k, k, 0)      free along the frame's z axis, pulled onto that line
//        plane guide         K = diag(0, 0, k)      free in the frame's x-y plane, pulled onto that plane
//        damping field       K = 0, B = diag(b,b,b) resists motion, like moving through honey
//
// 2. WALL (one-sided spring): the wall is the plane through x_d whose outward normal is n = R * (0,0,1).
//        d = n . (x_d - x)          penetration depth (> 0 when the cursor is inside the wall)
//        F = max(0, kz d - bz (n . v)) n    if d > 0,   F = 0 otherwise
//    max(0, ...) makes sure the wall only ever pushes you out, never pulls you in.
//
// 3. CUSTOM: three expressions Fx, Fy, Fz typed by a student (see myEXPR.h), e.g. a spring
//        Fx = -kx*(x - xd) - bx*vx
//
// 4. PATH (a curve to trace, with a wall around it). The curve lives in the target frame: centred on x_d and
//    turned by R, so one curve can lie flat, stand upright or tilt. Around it is a free tube of radius w (no
//    force inside it); beyond the tube the tube's wall pushes you back.
//        q = R^T (x - x_d)          the cursor, seen from the target frame
//        c = closest point of the curve to q,   d = |q - c|   (distance to the curve, the tracking error)
//        n = (q - c) / d            unit vector from the curve towards the cursor
//        p = d - w                  how far the cursor has pushed into the wall (> 0: inside the wall)
//        F = - fade min(Fsat, max(0, k (min(d, cap) - w) + g b dp/dt)) R n     if p > 0,   F = 0 otherwise
//                                   (k = kx, b = bx, dp/dt = n . R^T v, g = min(1, p / 2 mm), Fsat = force limit)
//    The wall of scenario 2, bent around a curve: a bigger k makes the wall stiffer to push into, a bigger w
//    gives more room before it starts, and b resists pushing in fast. max(0, ...) again means the wall only ever
//    pushes you back towards the curve. Three details keep it gentle at its edges:
//      - the spring stops growing at "cap" (min(d, cap)), the push saturates at the force limit (Fsat), and
//        between cap and cap + 1 cm the force fades to zero (fade = (cap + 1 cm - d) / 1 cm): a cursor far from
//        the path is not pulled across the workspace, and the edge of the field is a slope of at most 4 N per
//        cm, not a cliff;
//      - the damper comes in over the first 2 mm of the wall (g), so crossing the tube's edge fast is no jolt;
//      - the recorded error is always the true closest point of the whole curve. The force follows a "branch"
//        (the part of the curve it pulled towards last millisecond) until another part is 0.5 mm closer; then
//        it switches, and the force's direction blends from the old one to the new one over 50 ms. The same blend
//        starts when the direction turns by more than 2 degrees in one millisecond, which only happens near a
//        centre of curvature (between two humps of a sine wave, at a circle's centre). Only the direction is
//        blended: the size is always this millisecond's own (so never a force inside the free tube), times the
//        length of the blended direction, which is below 1 during a turn: a reversal passes through zero
//        instead of through a push sideways.
//
// Safety is NOT in this file on purpose: the lab engine clamps |F| to F_max, ramps forces in, and switches
// them off if the cursor moves too fast or the page stops answering. Keep equations here pure maths.
#pragma once

#include <Eigen/Dense>
#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <string>

#include "myEXPR.h"

namespace haptics {

using Vec3 = Eigen::Vector3d;
using Mat3 = Eigen::Matrix3d;

// Rotation matrix from roll, pitch, yaw (radians), Z-Y-X convention:  R = Rz(yaw) * Ry(pitch) * Rx(roll)
// Each AngleAxis is "turn by this angle about this axis"; multiplying them chains the turns.
inline Mat3 R_from_rpy(const Vec3& rpy) {
    return (Eigen::AngleAxisd(rpy.z(), Vec3::UnitZ()) *
            Eigen::AngleAxisd(rpy.y(), Vec3::UnitY()) *
            Eigen::AngleAxisd(rpy.x(), Vec3::UnitX())).toRotationMatrix();
}

enum class Kind { Free, Impedance, Wall, Custom, Path };

inline const char* kind_name(Kind k) {
    switch (k) {
        case Kind::Free: return "free";
        case Kind::Impedance: return "impedance";
        case Kind::Wall: return "wall";
        case Kind::Custom: return "custom";
        case Kind::Path: return "path";
    }
    return "free";
}
inline bool kind_from_name(const std::string& s, Kind& k) {
    if (s == "free") k = Kind::Free;
    else if (s == "impedance") k = Kind::Impedance;
    else if (s == "wall") k = Kind::Wall;
    else if (s == "custom") k = Kind::Custom;
    else if (s == "path") k = Kind::Path;
    else return false;
    return true;
}

// ------------------------------------------------------------------------------------------- the PATH curve
enum class PathShape { Line, Sine, Circle };

inline const char* shape_name(PathShape s) {
    switch (s) {
        case PathShape::Line: return "line";
        case PathShape::Sine: return "sine";
        case PathShape::Circle: return "circle";
    }
    return "line";
}
inline bool shape_from_name(const std::string& n, PathShape& s) {
    if (n == "line") s = PathShape::Line;
    else if (n == "sine") s = PathShape::Sine;
    else if (n == "circle") s = PathShape::Circle;
    else return false;
    return true;
}

constexpr double PATH_PI = 3.14159265358979323846;
constexpr double PATH_FADE = 0.01;   // m   the force fades out over this distance beyond "cap"
constexpr int PATH_WINDOW = 16;      // segments searched on each side of the branch followed last cycle
constexpr double PATH_HYST = 0.0005; // m   another part of the curve must be this much closer before the force switches to it
constexpr double PATH_BLEND = 0.05;  // s   after such a switch the force blends from the old one to the new one over this time
constexpr double PATH_DAMP_IN = 0.002;   // m   the damper comes in over this depth into the wall
constexpr double PATH_TURN_COS = 0.99939083;   // cos(2 deg): a faster turn of the force's direction starts the blend

// A curve in the target frame, stored as points joined by straight segments (360 segments for the sine
// wave and the circle: on a 4 cm circle a segment's chord is 5 micrometres from the true arc).
//   line:    a = length                                  from (-a/2, 0, 0) to (+a/2, 0, 0)
//   sine:    a = length, b = amplitude, c = cycles       y = b sin(2 pi c u), x = -a/2 + a u,  u from 0 to 1
//   circle:  a = radius                                  (a cos th, a sin th, 0), th from 0 to 2 pi (closed)
// build() and closest() never allocate memory, so both are safe inside the 1 kHz loop.
struct Path {
    static constexpr int MAX_PTS = 361;
    PathShape shape = PathShape::Line;
    double a = 0.10, b = 0.0, c = 0.0;
    int n = 0;                                // points in use (2 for a line)
    bool closed = false;                      // circle: the last point is the first one again
    std::array<Vec3, MAX_PTS> p{};            // the points (m, target frame)
    std::array<double, MAX_PTS> s{};          // arc length from the start to each point (m)
    double length = 0.0;
    // what force() remembers from one millisecond to the next (that is why these are "mutable")
    mutable int seg = -1;                     // the branch: segment the force pulled towards last cycle (-1: none)
    mutable double blend_t0 = -1.0;           // start of the running blend (s; -1: none running)
    mutable Vec3 blend_u0 = Vec3::Zero();     // direction of the force (unit, target frame) when it started
    mutable Vec3 last_F = Vec3::Zero();       // force (target frame) returned last cycle
    mutable double last_t = -1.0;             // time of the last cycle (s; -1: none yet)

    void reset_tracking() const { seg = -1; blend_t0 = -1.0; blend_u0.setZero(); last_F.setZero(); last_t = -1.0; }

    void build() {
        reset_tracking();
        if (shape == PathShape::Line) {
            n = 2;
            closed = false;
            p[0] = Vec3(-a / 2, 0, 0);
            p[1] = Vec3(a / 2, 0, 0);
        } else {
            n = MAX_PTS;
            closed = shape == PathShape::Circle;
            for (int i = 0; i < n; i++) {
                const double u = double(i) / (n - 1);
                if (shape == PathShape::Sine) p[i] = Vec3(-a / 2 + a * u, b * std::sin(2 * PATH_PI * c * u), 0);
                else p[i] = Vec3(a * std::cos(2 * PATH_PI * u), a * std::sin(2 * PATH_PI * u), 0);
            }
            if (closed) p[n - 1] = p[0];      // exactly closed, whatever the rounding of sin(2 pi)
        }
        s[0] = 0.0;
        for (int i = 1; i < n; i++) s[i] = s[i - 1] + (p[i] - p[i - 1]).norm();
        length = s[n - 1];
    }

    struct Hit {
        Vec3 c = Vec3::Zero();                // closest point (target frame)
        double d = std::numeric_limits<double>::infinity();   // distance to it (m)
        double s = 0.0;                       // arc length of the closest point from the start (m)
        int seg = -1;
    };

    // Closest point of the curve to q. local = true: only the PATH_WINDOW segments on each side of seg.
    // (A whole search is 360 segments, a few microseconds: cheap enough to run every millisecond.)
    Hit closest(const Vec3& q, bool local) const {
        Hit best;
        const int nseg = n - 1;
        if (nseg < 1) return best;
        double best_d2 = std::numeric_limits<double>::infinity();
        auto test = [&](int i) {
            const Vec3 A = p[i], AB = p[i + 1] - p[i];
            const double L2 = AB.squaredNorm();
            const double t = L2 > 0.0 ? std::clamp((q - A).dot(AB) / L2, 0.0, 1.0) : 0.0;
            const Vec3 cpt = A + t * AB;
            const double d2 = (q - cpt).squaredNorm();
            if (d2 < best_d2) { best_d2 = d2; best.c = cpt; best.s = s[i] + t * std::sqrt(L2); best.seg = i; }
        };
        if (local && seg >= 0 && seg < nseg) {
            for (int k = -PATH_WINDOW; k <= PATH_WINDOW; k++) {
                int i = seg + k;
                if (closed) i = ((i % nseg) + nseg) % nseg;
                else if (i < 0 || i >= nseg) continue;
                test(i);
            }
        } else {
            for (int i = 0; i < nseg; i++) test(i);
        }
        if (best.seg >= 0) best.d = std::sqrt(best_d2);
        return best;
    }
};

struct Scenario {
    Kind kind = Kind::Free;
    Vec3 x_d = Vec3::Zero();   // target point / a point on the line, plane or wall / centre of the path (m)
    Vec3 rpy = Vec3::Zero();   // orientation of the target frame (rad)
    Vec3 k = Vec3::Zero();     // stiffness along the target frame axes (N/m)
    Vec3 b = Vec3::Zero();     // damping along the target frame axes (N s/m)
    my::Expr fx, fy, fz;       // custom equations (Kind::Custom)
    Path path;                 // the curve (Kind::Path)
    double band_w = 0.003;     // free tube radius around the curve (m)
    double band_cap = 0.02;    // the spring stops growing at this distance from the curve; no force beyond cap + PATH_FADE (m)
    double f_sat = std::numeric_limits<double>::infinity();   // path: the push saturates here (N; the engine sets
                               // it to the force limit, so that the fade beyond cap starts from at most that)
};

// Extra quantities that are useful to plot and log
struct Detail {
    Vec3 e = Vec3::Zero();     // position error in the target frame, e = R^T (x_d - x)   (for a wall, e.z() = d;
                               // for a path, e = c - q: from the cursor to the closest point of the curve)
    double path_s = 0.0;       // path: arc length of the point the force follows (m; the closest point, except
                               //       within 0.5 mm of a switch between two parts of the curve)
    double path_d = 0.0;       // path: distance to the closest point of the whole curve (m), the tracking error
};

// THE function: force for scenario s at position x, velocity v and time t (s).
// (For a path it also updates what s.path remembers between cycles: the branch and the blend.)
inline Vec3 force(const Scenario& s, const Vec3& x, const Vec3& v, double t, Detail* detail = nullptr) {
    const Mat3 R = R_from_rpy(s.rpy);
    const Vec3 e = R.transpose() * (s.x_d - x);     // position error, target frame
    const Vec3 u = R.transpose() * v;               // velocity, target frame
    if (detail) detail->e = e;

    switch (s.kind) {
        case Kind::Free:
            return Vec3::Zero();

        case Kind::Impedance: {
            const Vec3 f_local = s.k.asDiagonal() * e - s.b.asDiagonal() * u;   // K e - B u
            return R * f_local;                                                 // back to the device frame
        }

        case Kind::Wall: {
            const double d = e.z();                         // penetration depth along the normal
            if (d <= 0.0) return Vec3::Zero();              // outside the wall: no force
            const double push = std::max(0.0, s.k.z() * d - s.b.z() * u.z());
            const Vec3 n = R.col(2);                        // outward normal = third column of R
            return push * n;
        }

        case Kind::Custom: {
            double vars[my::Expr::N_VARS] = {x.x(), x.y(), x.z(), v.x(), v.y(), v.z(), t,
                                             s.x_d.x(), s.x_d.y(), s.x_d.z(),
                                             s.k.x(), s.k.y(), s.k.z(), s.b.x(), s.b.y(), s.b.z()};
            return Vec3(s.fx.eval(vars), s.fy.eval(vars), s.fz.eval(vars));
        }

        case Kind::Path: {
            const Path& P = s.path;
            const Vec3 q = -e;                              // R^T (x - x_d): the cursor in the target frame
            if (P.n < 2 || !q.allFinite() || !u.allFinite()) { P.reset_tracking(); return Vec3::Zero(); }
            const double reach = s.band_cap + PATH_FADE;    // beyond this distance: no force
            // the true closest point of the whole curve: this is the tracking error that is shown and recorded
            const Path::Hit g = P.closest(q, false);
            // the force follows its branch until another part of the curve is PATH_HYST closer
            Path::Hit h = g;
            bool switched = false;
            if (P.seg >= 0) {
                const Path::Hit l = P.closest(q, true);
                if (l.seg >= 0 && l.d <= g.d + PATH_HYST) h = l;
                else switched = true;
            }
            P.seg = h.d <= reach ? h.seg : -1;              // out of reach: no branch (the force is zero there)
            if (detail) { detail->e = g.c - q; detail->path_s = h.s; detail->path_d = g.d; }
            Vec3 f = Vec3::Zero();                          // force in the target frame
            const double p = h.d - s.band_w;                // how far into the wall
            if (h.d > 1e-9 && p > 0.0 && s.band_cap > s.band_w) {
                const Vec3 n = (q - h.c) / h.d;             // from the curve towards the cursor
                const double spring = s.k.x() * (std::min(h.d, s.band_cap) - s.band_w);    // stops growing at cap
                const double damper = std::min(1.0, p / PATH_DAMP_IN) * s.b.x() * n.dot(u); // comes in over 2 mm
                const double push = std::min(s.f_sat, std::max(0.0, spring + damper));     // never pulling
                const double fade = std::clamp((reach - h.d) / PATH_FADE, 0.0, 1.0);
                f = -(fade * push) * n;                     // back towards the curve
            }
            // a switch of branch, or a fast turn of the direction: blend the direction from last cycle's (starting
            // one cycle back, so that repeated starts act as a 50 ms low-pass filter instead of freezing it)
            const double nf = f.norm(), nl = P.last_F.norm();
            const bool turned = nf > 1e-3 && nl > 1e-3 && f.dot(P.last_F) < PATH_TURN_COS * nf * nl;
            if ((switched || turned) && nl > 1e-3 && P.last_t >= 0.0 && P.last_t <= t) { P.blend_t0 = P.last_t; P.blend_u0 = P.last_F / nl; }
            if (P.blend_t0 >= 0.0) {
                const double a = (t - P.blend_t0) / PATH_BLEND;
                if (a >= 0.0 && a < 1.0) {
                    if (nf > 0.0) f = nf * (P.blend_u0 + a * (f / nf - P.blend_u0));   // this size, blended direction
                } else P.blend_t0 = -1.0;
            }
            if (!f.allFinite()) f.setZero();
            P.last_F = f;
            P.last_t = t;
            return R * f;                                   // in the device frame
        }
    }
    return Vec3::Zero();
}

}  // namespace haptics
