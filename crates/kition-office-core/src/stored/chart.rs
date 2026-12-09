//! T11: a chart, in the form `KitDrawing` (section 6, DR15 to DR16c) describes one
//! ([`ChartSpec`]), with the formatting, axes, labels and kept parts a chart part holds added.
//!
//! A series' data are inline values (`values`, `xValues`, `sizes`, and the chart's
//! `categories`) or references into a workbook (`{"ref": "Sheet1!$B$2:$B$5"}` for the name, the
//! categories, the values, the X values and the sizes): a spreadsheet stores references, a slide
//! or a page stores values, and a reader of either reads the same type. [`Chart::resolved`]
//! replaces references by the values a kit's cells give, so a chart is described
//! ([`ChartSpec`]) with its values.

use serde::{Deserialize, Serialize};

use super::convert::ConvertError;
use super::effects::Effects;
use super::fill::Fill;
use super::line::Line;
use super::picture::KeptRel;
use super::text::RunProps;
use super::theme::ColorScheme;
use super::{is_false, is_zero};
use crate::chart::{self as described, AxisSpec, ChartKind, ChartSpec, LegendPos, SeriesSpec};
use crate::model;

// ---------------------------------------------------------------------------------------------
// Data

/// A reference into a workbook: the formula text of a range or a cell (`Sheet1!$B$2:$B$5`),
/// written `{"ref": "…"}`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize)]
pub struct CellRef {
    #[serde(rename = "ref")]
    pub formula: String,
}

/// Read from an object with the one member `ref` only (a derived reader would also take `["…"]`).
impl<'de> Deserialize<'de> for CellRef {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<CellRef, D::Error> {
        let map = serde_json::Map::<String, serde_json::Value>::deserialize(d)?;
        match (map.len(), map.get("ref")) {
            (1, Some(serde_json::Value::String(formula))) => Ok(CellRef { formula: formula.clone() }),
            _ => Err(serde::de::Error::custom("a reference is {\"ref\": \"<formula>\"}")),
        }
    }
}

impl CellRef {
    pub fn new(formula: &str) -> CellRef {
        CellRef { formula: formula.into() }
    }
}

/// A series' name: a text, or a reference to the cell holding it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SeriesName {
    Text(String),
    Ref(CellRef),
}

impl Default for SeriesName {
    fn default() -> Self {
        SeriesName::Text(String::new())
    }
}

/// Numbers of a series: inline, one per point with `null` for a missing point (`KitDrawing`
/// DR15; the one place a stored value holds `null`), or a reference to the cells holding them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum NumberData {
    Values(Vec<Option<f64>>),
    Ref(CellRef),
}

impl Default for NumberData {
    fn default() -> Self {
        NumberData::Values(Vec::new())
    }
}

impl NumberData {
    /// The inline values; `None` for a reference.
    pub fn values(&self) -> Option<&[Option<f64>]> {
        match self {
            NumberData::Values(v) => Some(v),
            NumberData::Ref(_) => None,
        }
    }
    fn is_ref(&self) -> bool {
        matches!(self, NumberData::Ref(_))
    }
}

/// What a kit answers for a reference: the cells' numbers (an empty or text cell is `None`) and
/// their texts, in order.
pub trait Cells {
    fn numbers(&mut self, formula: &str) -> Vec<Option<f64>>;
    fn texts(&mut self, formula: &str) -> Vec<String>;
}

// ---------------------------------------------------------------------------------------------
// Text, layout and areas

/// The text of a chart element: run properties (written as its own members), a rotation and
/// whether it runs vertically.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartText {
    #[serde(flatten)]
    pub props: RunProps,
    /// Degrees; left out: automatic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<f64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub vertical: bool,
}

impl ChartText {
    pub fn is_default(&self) -> bool {
        *self == ChartText::default()
    }
}

/// A manual layout (`c:manualLayout`), fractions of the chart's size: `x`, `y` from its top left
/// corner when `xEdge`/`yEdge`, else offsets from the automatic position; `width`, `height` a
/// size.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManualLayout {
    /// The layout is the plot area's inner rectangle (without tick labels).
    #[serde(skip_serializing_if = "is_false")]
    pub inner: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(skip_serializing_if = "is_false")]
    pub x_edge: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub y_edge: bool,
}

/// The box of a title, a legend or an axis title: its text, fill, border, effects, place and
/// whether it overlaps the plot area.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ElementFormat {
    #[serde(skip_serializing_if = "ChartText::is_default")]
    pub text: ChartText,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<Fill>,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
    #[serde(skip_serializing_if = "no_effects")]
    pub effects: Effects,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<ManualLayout>,
    #[serde(skip_serializing_if = "is_false")]
    pub overlay: bool,
}

impl ElementFormat {
    pub fn is_default(&self) -> bool {
        *self == ElementFormat::default()
    }
}

fn no_effects(e: &Effects) -> bool {
    *e == Effects::default()
}

/// The chart area or the plot area: its fill, border, effects and (the plot area's) layout.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Area {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<Fill>,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
    #[serde(skip_serializing_if = "no_effects")]
    pub effects: Effects,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<ManualLayout>,
}

impl Area {
    pub fn is_default(&self) -> bool {
        *self == Area::default()
    }
}

// ---------------------------------------------------------------------------------------------
// Labels

/// Where a data label sits (`KitDrawing` DR16a).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LabelPos {
    BestFit,
    Bottom,
    Center,
    InsideBase,
    InsideEnd,
    Left,
    OutsideEnd,
    Right,
    Top,
}

impl LabelPos {
    pub const ALL: [LabelPos; 9] = [
        LabelPos::BestFit,
        LabelPos::Bottom,
        LabelPos::Center,
        LabelPos::InsideBase,
        LabelPos::InsideEnd,
        LabelPos::Left,
        LabelPos::OutsideEnd,
        LabelPos::Right,
        LabelPos::Top,
    ];

    /// Its name, as `KitDrawing` and the stored chart write it.
    pub fn name(self) -> &'static str {
        match self {
            LabelPos::BestFit => "bestFit",
            LabelPos::Bottom => "bottom",
            LabelPos::Center => "center",
            LabelPos::InsideBase => "insideBase",
            LabelPos::InsideEnd => "insideEnd",
            LabelPos::Left => "left",
            LabelPos::OutsideEnd => "outsideEnd",
            LabelPos::Right => "right",
            LabelPos::Top => "top",
        }
    }

    pub fn parse(name: &str) -> Option<LabelPos> {
        LabelPos::ALL.into_iter().find(|p| p.name() == name)
    }

    /// Its DrawingML name (`ST_DLblPos`), for the readers and writers of Office files.
    pub fn ooxml(self) -> &'static str {
        match self {
            LabelPos::BestFit => "bestFit",
            LabelPos::Bottom => "b",
            LabelPos::Center => "ctr",
            LabelPos::InsideBase => "inBase",
            LabelPos::InsideEnd => "inEnd",
            LabelPos::Left => "l",
            LabelPos::OutsideEnd => "outEnd",
            LabelPos::Right => "r",
            LabelPos::Top => "t",
        }
    }

    /// The position a DrawingML `dLblPos` names.
    pub fn from_ooxml(name: &str) -> Option<LabelPos> {
        LabelPos::ALL.into_iter().find(|p| p.ooxml() == name)
    }
}

/// How data labels look, apart from whether they show the value and where they sit: what else
/// they show, their number format, separator, text, box, place, and the points whose labels are
/// deleted or set apart.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LabelFormat {
    /// Show the category name, the series name, the percentage (pie), the bubble size, the
    /// legend key.
    #[serde(skip_serializing_if = "is_false")]
    pub category: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub series: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub percent: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub bubble_size: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub legend_key: bool,
    /// A spreadsheet number format code (`0.0%`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub separator: Option<String>,
    #[serde(skip_serializing_if = "ChartText::is_default")]
    pub text: ChartText,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<Fill>,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<ManualLayout>,
    /// Points whose label is deleted, by index.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub deleted: Vec<usize>,
    /// Points whose label has its own settings.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<PointLabels>,
}

impl LabelFormat {
    pub fn is_default(&self) -> bool {
        *self == LabelFormat::default()
    }
}

/// A series' or a point's data labels (`c:dLbls`, `c:dLbl`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataLabels {
    /// Show the value.
    #[serde(default, skip_serializing_if = "is_false")]
    pub value: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<LabelPos>,
    #[serde(flatten)]
    pub format: LabelFormat,
}

/// One point's label settings, by the point's index.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointLabels {
    pub index: usize,
    #[serde(flatten)]
    pub labels: DataLabels,
}

// ---------------------------------------------------------------------------------------------
// Series

/// A series' trendline (`c:trendline`), with `KitDrawing` DR16b's members first.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Trendline {
    /// One of `chart::TRENDLINES` (`linear`, `exp`, `log`, `poly`, `power`, `movingAvg`).
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub period: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forward: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backward: Option<f64>,
    /// Where it crosses the value axis, when set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intercept: Option<f64>,
    /// Its own name in the legend.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
}

/// Which way error bars reach from a point (DrawingML `ST_ErrBarType`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BarType {
    #[default]
    Both,
    Plus,
    Minus,
}

impl BarType {
    fn is_both(&self) -> bool {
        *self == BarType::Both
    }
}

/// A series' error bars (`c:errBars`), with `KitDrawing` DR16b's members first.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ErrorBars {
    /// The amount's type: one of `chart::ERROR_BARS` (`fixedVal`, `percentage`, `stdDev`,
    /// `stdErr`) or `cust` (amounts per point, `plus` and `minus`).
    pub kind: String,
    /// The amount in its type's unit: a value (`fixedVal`), a percent (`percentage`), a number
    /// of standard deviations (`stdDev`); left out: the type's default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(skip_serializing_if = "BarType::is_both")]
    pub bar_type: BarType,
    #[serde(skip_serializing_if = "is_false")]
    pub no_end_cap: bool,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
    /// A custom amount's plus and minus values per point.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plus: Option<NumberData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minus: Option<NumberData>,
}

/// One data point's own look (`c:dPt`), by its index.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DataPoint {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<Fill>,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
    #[serde(skip_serializing_if = "no_effects")]
    pub effects: Effects,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker_fill: Option<Fill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker_stroke: Option<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker_effects: Option<Effects>,
    /// A pie slice pulled out, as a fraction of the radius.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub explosion: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invert_if_negative: Option<bool>,
}

/// One series, with `KitDrawing` DR15 and DR16a to DR16c's members first.
///
/// Its paint is `color` when it is one colour and `fill` otherwise; its pen's width is
/// `lineWidth` and the rest of the pen `stroke`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Series {
    #[serde(default)]
    pub name: SeriesName,
    #[serde(default)]
    pub values: NumberData,
    /// A reference to the series' categories (a chart with inline data has its `categories`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub categories: Option<CellRef>,
    /// A scatter or bubble series' X values.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_values: Option<NumberData>,
    /// A bubble series' sizes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sizes: Option<NumberData>,
    #[serde(flatten, with = "super::paint")]
    pub fill: Option<Fill>,
    /// Its own type in a combination chart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<ChartKind>,
    #[serde(flatten, with = "pen")]
    pub stroke: Line,
    /// Its marker symbol: one of `chart::MARKERS`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
    /// The marker's size, points, and its paint, pen and effects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_fill: Option<Fill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_stroke: Option<Line>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_effects: Option<Effects>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub smooth: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trendline: Option<Trendline>,
    /// Trendlines after the first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more_trendlines: Vec<Trendline>,
    /// Error bars along the values.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_bars: Option<ErrorBars>,
    /// A scatter or bubble series' error bars along X.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_error_bars: Option<ErrorBars>,
    /// Sets of error bars along the values after the first (`errorBars`), in the order the part
    /// gives them; empty while `errorBars` is none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more_error_bars: Vec<ErrorBars>,
    /// Sets of error bars along X after the first (`xErrorBars`); empty while `xErrorBars` is
    /// none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more_x_error_bars: Vec<ErrorBars>,
    /// Plotted against the secondary value axis.
    #[serde(default, skip_serializing_if = "is_false")]
    pub secondary: bool,
    /// The ids of the axes (in the chart's `axes`) it is plotted against.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub axes: Vec<u32>,
    /// Its place in the automatic colour sequence (`c:idx`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
    #[serde(default, skip_serializing_if = "no_effects")]
    pub effects: Effects,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub labels: Option<DataLabels>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<DataPoint>,
    /// Pie slices pulled out, as a fraction of the radius.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub explosion: f64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub invert_if_negative: bool,
    /// The values' number format code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number_format: Option<String>,
    /// A waterfall's points that are totals (drawn from zero), by index.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub totals: Vec<usize>,
}

/// A series' pen as written: its width `lineWidth` (`KitDrawing` DR16a), the rest `stroke`.
mod pen {
    use serde::de::Error as _;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    use super::Line;

    #[derive(Default, Serialize, Deserialize)]
    #[serde(default, rename_all = "camelCase")]
    struct Pen {
        #[serde(skip_serializing_if = "Option::is_none")]
        line_width: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        stroke: Option<Line>,
    }

    pub fn serialize<S: Serializer>(stroke: &Line, s: S) -> Result<S::Ok, S::Error> {
        let rest = Line { width: None, ..stroke.clone() };
        Pen { line_width: stroke.width, stroke: (!rest.is_empty()).then_some(rest) }.serialize(s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Line, D::Error> {
        let pen = Pen::deserialize(d)?;
        let mut line = pen.stroke.unwrap_or_default();
        if line.width.is_some() {
            return Err(D::Error::custom("a series' line width is `lineWidth`, not `stroke.width`"));
        }
        line.width = pen.line_width;
        Ok(line)
    }
}

impl Series {
    /// A series named `name` with inline `values`.
    pub fn inline(name: &str, values: Vec<Option<f64>>) -> Series {
        Series { name: SeriesName::Text(name.into()), values: NumberData::Values(values), ..Default::default() }
    }

    /// Whether any of its data is a reference.
    pub fn has_refs(&self) -> bool {
        matches!(self.name, SeriesName::Ref(_))
            || self.values.is_ref()
            || self.categories.is_some()
            || self.x_values.as_ref().is_some_and(NumberData::is_ref)
            || self.sizes.as_ref().is_some_and(NumberData::is_ref)
            || self.all_error_bars().any(|e| e.plus.as_ref().is_some_and(NumberData::is_ref) || e.minus.as_ref().is_some_and(NumberData::is_ref))
    }

    /// Every set of error bars it has: `errorBars`, `xErrorBars`, then the further sets of each.
    pub fn all_error_bars(&self) -> impl Iterator<Item = &ErrorBars> {
        self.error_bars.iter().chain(&self.x_error_bars).chain(&self.more_error_bars).chain(&self.more_x_error_bars)
    }
}

// ---------------------------------------------------------------------------------------------
// Axes and the rest of the chart

/// What an axis measures.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AxisKind {
    #[default]
    Category,
    Value,
    Date,
    Series,
}

/// Which side of the plot area an axis is on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AxisPos {
    #[default]
    Bottom,
    Left,
    Right,
    Top,
}

/// A tick mark (DrawingML `ST_TickMark`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TickMark {
    None,
    In,
    Out,
    Cross,
}

/// Where tick labels sit (DrawingML `ST_TickLblPos`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TickLabelPos {
    NextTo,
    Low,
    High,
    None,
}

/// Where an axis crosses the other (DrawingML `ST_Crosses`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Crosses {
    AutoZero,
    Min,
    Max,
}

/// Whether a value axis crosses between categories or on them (DrawingML `ST_CrossBetween`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CrossBetween {
    Between,
    MidCat,
}

/// An axis as the chart part has it, with `KitDrawing` DR16a's members (`min`, `max`, `major`,
/// `numberFormat`, `hidden`) under the same names.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Axis {
    /// Its id, which series (`axes`) and the axis it crosses (`crossAxis`) name.
    pub id: u32,
    pub kind: AxisKind,
    pub position: AxisPos,
    #[serde(skip_serializing_if = "is_false")]
    pub hidden: bool,
    /// Runs from its maximum to its minimum.
    #[serde(skip_serializing_if = "is_false")]
    pub reversed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    /// The distance between major and minor tick marks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub major: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minor: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_base: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub major_tick: Option<TickMark>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minor_tick: Option<TickMark>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_position: Option<TickLabelPos>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke: Option<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub major_gridlines: Option<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minor_gridlines: Option<Line>,
    /// The tick labels' text.
    #[serde(skip_serializing_if = "ChartText::is_default")]
    pub text: ChartText,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "ElementFormat::is_default")]
    pub title_format: ElementFormat,
    /// The id of the axis it crosses.
    #[serde(skip_serializing_if = "is_zero_u32")]
    pub cross_axis: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crosses: Option<Crosses>,
    /// Crosses the other axis at this value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crosses_at: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cross_between: Option<CrossBetween>,
    /// Every n-th category is labelled.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_skip: Option<u32>,
    /// The labels' distance from the axis, as a fraction of the default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_offset: Option<f64>,
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// A stock chart's up and down bars: the gap between them (a fraction of a bar's width), their
/// paints and pens.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UpDownBars {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gap_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up: Option<Fill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub down: Option<Fill>,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub up_stroke: Line,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub down_stroke: Line,
}

/// A data table under the plot area (`c:dTable`): which borders it draws, whether it shows the
/// legend keys, its pen and its text.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DataTable {
    #[serde(skip_serializing_if = "is_false")]
    pub horizontal: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub vertical: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub outline: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub keys: bool,
    #[serde(skip_serializing_if = "Line::is_empty")]
    pub stroke: Line,
    #[serde(skip_serializing_if = "ChartText::is_default")]
    pub text: ChartText,
}

/// A 3-D chart's view: turned `rotX` and `rotY` degrees, `depth` as a fraction of its width.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct View3d {
    pub rotation_x: f64,
    pub rotation_y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub depth: Option<f64>,
}

/// What a chart keeps only to write its file back unchanged: the chart part as read
/// (`c:chartSpace`) and the parts its relationships name (style and colour parts, an embedded
/// workbook). An editor or an agent never reads it; a kit writes the kept part back only while it
/// still reads as the chart (`chart::codec::patch` changes it in place).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChartKept {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub xml: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rels: Vec<KeptRel>,
}

impl ChartKept {
    pub fn is_empty(&self) -> bool {
        self.xml.is_none() && self.rels.is_empty()
    }
}

/// A chart: `KitDrawing`'s description (`kind`, `title`, `categories`, `series`, `legend`,
/// `dataLabels`, `gridlines`, `xTitle`, `yTitle`, `xAxis`, `yAxis`, `dataLabelPosition`; the
/// first five written as the description writes them, even when empty) and every other member
/// a chart part holds.
///
/// `xAxis`, `yAxis`, `xTitle`, `yTitle` and `gridlines` are the main axes as described; `axes`
/// lists every axis in full when the file gave them, and a kit that changes a described member
/// changes the main axis that holds it too.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chart {
    #[serde(default)]
    pub kind: ChartKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The categories of a chart with inline data.
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub series: Vec<Series>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legend: Option<LegendPos>,
    /// The data labels show the values.
    #[serde(default)]
    pub data_labels: bool,
    /// The value axis has major gridlines.
    #[serde(default)]
    pub gridlines: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y_title: Option<String>,
    #[serde(default, skip_serializing_if = "AxisSpec::is_default")]
    pub x_axis: AxisSpec,
    #[serde(default, skip_serializing_if = "AxisSpec::is_default")]
    pub y_axis: AxisSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_label_position: Option<LabelPos>,
    /// The rest of the chart's data label settings (`dataLabels` and `dataLabelPosition` are
    /// the value and the place).
    #[serde(default, skip_serializing_if = "LabelFormat::is_default")]
    pub labels: LabelFormat,
    #[serde(default, skip_serializing_if = "ElementFormat::is_default")]
    pub title_format: ElementFormat,
    #[serde(default, skip_serializing_if = "ElementFormat::is_default")]
    pub legend_format: ElementFormat,
    /// Legend entries deleted, by index.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub legend_deleted: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub axes: Vec<Axis>,
    /// The chart style number (1 to 48) and colour palette name (`colorful1`, `monochrome3`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<String>,
    /// Each point of a one-series chart takes its own colour.
    #[serde(default, skip_serializing_if = "is_false")]
    pub vary_colors: bool,
    /// Its stacked line and stacked area plots (the chart's `kind` or a series' own `kind`
    /// `stackedLine` or `stackedArea`) are stacked to 100% (DrawingML grouping
    /// `percentStacked`). A column or bar chart says so in its kind (`percentColumn`,
    /// `percentBar`), so this is written only while the chart has a stacked line or area plot;
    /// see [`Chart::is_percent`].
    #[serde(default, skip_serializing_if = "is_false")]
    pub percent_stacked: bool,
    /// The gap between bar clusters and the bars' overlap, fractions of a bar's width; a
    /// doughnut's hole, a fraction of its size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlap: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hole_size: Option<f64>,
    /// Where a pie's first slice starts, degrees clockwise from the top.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub first_slice_angle: f64,
    /// A bubble chart's bubble scale, a fraction of the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bubble_scale: Option<f64>,
    /// A scatter chart's style (`marker`, `lineMarker`, `line`, `smooth`, `smoothMarker`,
    /// `none`) and a radar chart's (`standard`, `marker`, `filled`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scatter_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radar_style: Option<String>,
    /// A pie of a pie (`pie`) or a bar of a pie (`bar`): the second plot's size (a fraction of
    /// the first), how points are split (`auto`, `cust`, `percent`, `pos`, `val`) and where.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub of_pie: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second_pie_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split_pos: Option<f64>,
    /// How missing points are drawn (`gap`, `span`, `zero`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blanks_as: Option<String>,
    /// Drawn in 3-D, and its view.
    #[serde(default, skip_serializing_if = "is_false")]
    pub three_d: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view3d: Option<View3d>,
    /// The number format of numeric categories (dates).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_format: Option<String>,
    /// Every text's defaults.
    #[serde(default, skip_serializing_if = "ChartText::is_default")]
    pub text: ChartText,
    #[serde(default, skip_serializing_if = "Area::is_default")]
    pub chart_area: Area,
    #[serde(default, skip_serializing_if = "Area::is_default")]
    pub plot_area: Area,
    #[serde(default, skip_serializing_if = "is_false")]
    pub rounded_corners: bool,
    /// The colours a theme override gives the chart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_scheme: Option<ColorScheme>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_lines: Option<Line>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hi_low_lines: Option<Line>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_lines: Option<Line>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub up_down_bars: Option<UpDownBars>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_table: Option<DataTable>,
    /// The range a chart made from cells was made from, and whether its series are its rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<CellRef>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub by_rows: bool,
    #[serde(default, skip_serializing_if = "ChartKept::is_empty")]
    pub kept: ChartKept,
}

impl Chart {
    /// A new chart's sample data (`ChartSpec::sample`).
    pub fn sample(kind: ChartKind) -> Chart {
        Chart::try_from(&ChartSpec::sample(kind)).unwrap_or_default()
    }

    /// Whether any series' data is a reference.
    pub fn has_refs(&self) -> bool {
        self.series.iter().any(Series::has_refs)
    }

    /// Whether a plot of `kind` (the chart's `kind`, or a series' own) is stacked to 100%: a
    /// `percentColumn` or `percentBar` plot, or a `stackedLine` or `stackedArea` plot of a chart
    /// that is `percentStacked`.
    pub fn is_percent(&self, kind: &ChartKind) -> bool {
        match kind {
            ChartKind::PercentColumn | ChartKind::PercentBar => true,
            ChartKind::StackedLine | ChartKind::StackedArea => self.percent_stacked,
            _ => false,
        }
    }

    /// Whether it has a stacked line or stacked area plot, the plots `percentStacked` is about.
    pub fn has_stacked_line_or_area(&self) -> bool {
        let stacked = |k: &ChartKind| matches!(k, ChartKind::StackedLine | ChartKind::StackedArea);
        stacked(&self.kind) || self.series.iter().any(|s| s.kind.as_ref().is_some_and(stacked))
    }

    /// The chart with every reference replaced by what `cells` answers: names, values, X values,
    /// sizes and custom error amounts inline, and the chart's categories the first series'
    /// categories when it has none of its own.
    pub fn resolved(&self, cells: &mut dyn Cells) -> Chart {
        let mut out = self.clone();
        let mut numbers = |d: &mut NumberData| {
            if let NumberData::Ref(r) = d {
                *d = NumberData::Values(cells.numbers(&r.formula));
            }
        };
        let mut categories: Option<String> = None;
        let mut texts: Vec<(usize, String)> = Vec::new();
        for (i, s) in out.series.iter_mut().enumerate() {
            numbers(&mut s.values);
            for d in [s.x_values.as_mut(), s.sizes.as_mut()].into_iter().flatten() {
                numbers(d);
            }
            let more = s.more_error_bars.iter_mut().chain(s.more_x_error_bars.iter_mut());
            for e in s.error_bars.iter_mut().chain(s.x_error_bars.iter_mut()).chain(more) {
                for d in [e.plus.as_mut(), e.minus.as_mut()].into_iter().flatten() {
                    numbers(d);
                }
            }
            if let SeriesName::Ref(r) = &s.name {
                texts.push((i, r.formula.clone()));
            }
            if let Some(r) = s.categories.take()
                && categories.is_none()
            {
                categories = Some(r.formula);
            }
        }
        for (i, formula) in texts {
            let name = cells.texts(&formula).join(" ");
            if let Some(s) = out.series.get_mut(i) {
                s.name = SeriesName::Text(name);
            }
        }
        if let Some(formula) = categories.filter(|_| out.categories.is_empty()) {
            out.categories = cells.texts(&formula);
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------
// The description

fn stored_color(c: &model::Color) -> Result<Fill, ConvertError> {
    Ok(Fill::Solid(super::convert::stored_colour(c)?))
}

/// A stored paint as a described series colour: one colour, not the automatic one.
fn described_color(fill: &Option<Fill>) -> Result<Option<model::Color>, ConvertError> {
    match fill {
        Some(Fill::Solid(c)) if !c.is_auto() => Ok(Some(super::convert::described_colour(c)?)),
        _ => Ok(None),
    }
}

fn number_text(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 { format!("{}", v as i64) } else { v.to_string() }
}

/// A described chart, stored: every member it names, nothing else set.
impl TryFrom<&ChartSpec> for Chart {
    type Error = ConvertError;
    fn try_from(c: &ChartSpec) -> Result<Chart, ConvertError> {
        let mut series = Vec::with_capacity(c.series.len());
        for s in &c.series {
            series.push(Series {
                name: SeriesName::Text(s.name.clone()),
                values: NumberData::Values(s.values.clone()),
                fill: s.color.as_ref().map(stored_color).transpose()?,
                kind: s.kind.clone(),
                stroke: Line { width: s.line_width, ..Default::default() },
                marker: s.marker.clone(),
                smooth: s.smooth,
                trendline: s.trendline.as_ref().map(|t| Trendline {
                    kind: t.kind.clone(),
                    order: t.order,
                    period: t.period,
                    forward: t.forward,
                    backward: t.backward,
                    ..Default::default()
                }),
                error_bars: s.error_bars.as_ref().map(|e| ErrorBars { kind: e.kind.clone(), value: e.value, ..Default::default() }),
                secondary: s.secondary,
                points: s
                    .points
                    .iter()
                    .map(|p| Ok(DataPoint { index: p.index, fill: Some(stored_color(&p.fill.color)?), ..Default::default() }))
                    .collect::<Result<Vec<_>, ConvertError>>()?,
                ..Default::default()
            });
        }
        let data_label_position = match c.data_label_position.as_deref() {
            None => None,
            Some(name) => Some(LabelPos::parse(name).ok_or_else(|| ConvertError(format!("`{name}` is not a data label position")))?),
        };
        Ok(Chart {
            kind: c.kind.clone(),
            title: c.title.clone(),
            categories: c.categories.clone(),
            series,
            legend: c.legend,
            data_labels: c.data_labels,
            gridlines: c.gridlines,
            x_title: c.x_title.clone(),
            y_title: c.y_title.clone(),
            x_axis: c.x_axis.clone(),
            y_axis: c.y_axis.clone(),
            data_label_position,
            labels: LabelFormat { number_format: c.labels.number_format.clone(), ..Default::default() },
            ..Default::default()
        })
    }
}

/// The stored chart, described: the members `KitDrawing` names, with a series' colour when its
/// paint is one colour, its first trendline, and its error bars when they reach both ways along
/// the values by an amount the description has (not `cust`; the further sets are not described).
/// A stacked line or area plot stacked to 100% (`percentStacked`) is described by its stacked
/// kind, and a chart stored from a description is not `percentStacked`. A scatter chart without categories
/// is described with its first series' X values as its categories (DR15). A chart whose data are
/// references fails: describe [`Chart::resolved`].
impl TryFrom<&Chart> for ChartSpec {
    type Error = ConvertError;
    fn try_from(c: &Chart) -> Result<ChartSpec, ConvertError> {
        if c.has_refs() {
            return Err(ConvertError("a chart whose data are references is described with the values they hold (`Chart::resolved`)".into()));
        }
        let mut series = Vec::with_capacity(c.series.len());
        for s in &c.series {
            let (SeriesName::Text(name), NumberData::Values(values)) = (&s.name, &s.values) else {
                return Err(ConvertError("a series' data are references".into()));
            };
            series.push(SeriesSpec {
                name: name.clone(),
                values: values.clone(),
                color: described_color(&s.fill)?,
                kind: s.kind.clone(),
                line_width: s.stroke.width,
                marker: s.marker.clone(),
                smooth: s.smooth,
                trendline: s.trendline.as_ref().map(|t| described::Trendline {
                    kind: t.kind.clone(),
                    order: t.order,
                    period: t.period,
                    forward: t.forward,
                    backward: t.backward,
                }),
                error_bars: s
                    .error_bars
                    .as_ref()
                    .filter(|e| e.bar_type == BarType::Both && e.kind != "cust")
                    .map(|e| described::ErrorBars { kind: e.kind.clone(), value: e.value }),
                secondary: s.secondary,
                // The points with one colour of their own.
                points: s
                    .points
                    .iter()
                    .filter_map(|p| match described_color(&p.fill) {
                        Ok(Some(color)) => Some(Ok(described::PointSpec::new(p.index, color))),
                        Ok(None) => None,
                        Err(error) => Some(Err(error)),
                    })
                    .collect::<Result<Vec<_>, ConvertError>>()?,
            });
        }
        let mut categories = c.categories.clone();
        if categories.is_empty()
            && c.kind == ChartKind::Scatter
            && let Some(Some(NumberData::Values(x))) = c.series.first().map(|s| &s.x_values)
        {
            categories = x.iter().map(|v| v.map(number_text).unwrap_or_default()).collect();
        }
        Ok(ChartSpec {
            kind: c.kind.clone(),
            title: c.title.clone(),
            categories,
            series,
            legend: c.legend,
            data_labels: c.data_labels,
            gridlines: c.gridlines,
            x_title: c.x_title.clone(),
            y_title: c.y_title.clone(),
            x_axis: c.x_axis.clone(),
            y_axis: c.y_axis.clone(),
            data_label_position: c.data_label_position.map(|p| p.name().to_string()),
            labels: described::LabelsSpec { number_format: c.labels.number_format.clone() },
        })
    }
}
