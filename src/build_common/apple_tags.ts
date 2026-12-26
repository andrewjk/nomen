/**
 * Struct, union and enum tags the Apple frameworks declare (macOS and iOS
 * SDKs). A GUI build imports them into the same C as Nomen's own types, whose
 * typedefs are renamed there (`nm_Size`) but whose tags aren't, since raw code
 * says `struct Foo`: a Nomen `FileInfo` was a redefinition of Finder.h's.
 * `test/apple_tags.test.ts` checks this list against the installed SDK.
 */
const APPLE_TAGS = new Set(
	`
	AliasRecord AnchorPoint AnchorPointTable AnkrTable AppParameters ApplicationSpecificChunk
	AsscEntry AudioRecordingChunk AuthorizationFlags AuthorizationOpaqueRef BTreeKey
	BTreeKeyLimits BitMap CM2Header CM2Profile CM4Header CQDProcs CatPositionRec ChunkHeader
	ColorSpec ColorSyncAlphaInfo ColorSyncCMM ColorSyncDataDepth ColorSyncProfile
	ColorSyncTransform ColorTable Comment CommentsChunk CommonChunk ContainerChunk
	CustomBadgeResource DInfo DXInfo DateCacheRecord DateTimeRec DeferredTask DelimiterInfo
	EAGLRenderingAPI ExceptionInfo ExceptionInformation ExceptionInformationPowerPC ExtCommonChunk
	ExtComponentResource ExtendedFileInfo ExtendedFolderInfo FInfo FPUInformationPowerPC FVector
	FXInfo FamRec FileInfo FixedPoint FixedRect Float32Point Float80 Float96 FolderDesc FolderInfo
	FolderRouting FontAssoc FontInfo FontRec FontVariation FormatVersionChunk GDevice
	GetVolParmsInfoBuffer GrafPort IconFamilyElement IconFamilyResource InstrumentChunk Intl0Rec
	Intl1Rec IntlText Itl1ExtRec Itl4Rec Itl5Record ItlbExtRecord ItlbRecord ItlcRecord
	JournalInfoBlock LLCStyleInfo LaunchParamBlockRec LocalDateTime LocaleAndVariant LongDateCvt
	LongDateRec LtagStringRange LtagTable MacPolygon MachineInformationPowerPC MachineLocation
	Marker MarkerChunk MemoryExceptionInformation MixedModeStateRecord NCMConcatProfileSet
	NCMConcatProfileSpec NCMDeviceProfileInfo NItl4Rec NameTable NumFormatString NumVersion
	NumVersionVariant NumberParts OSNotificationHeader OSNotificationHeader64 OffPair OffsetArray
	OpenCPicParams ParamBlockRec PasteboardFlavorFlags PasteboardStandardLocation
	PasteboardSyncFlags Pattern PhonemeDescriptor PhonemeInfo Picture PixMap PixPat Point
	ProcessInfoExtendedRec ProcessInfoRec ProcessSerialNumber PropLookupSegment PropLookupSingle
	PropTable QElem QHdr RGBColor Rect RegisterInformationPowerPC
	RegisteredComponentInstanceRecord RegisteredComponentRecord ResourceSpec RoutineDescriptor
	RoutineRecord RoutingResourceEntry RuleBasedTrslRecord SchedulerInfoRec ScriptCodeRun
	SessionAttributeBits SessionCreationFlags SizeResourceRec SleepQRec SoundDataChunk
	SpeechChannelRecord SpeechErrorInfo SpeechStatusInfo SpeechVersionInfo SpeechXtndData
	StyleTable TMTask TScriptingSizeResource TableDirectoryRecord TextChunk TextEncodingRec
	TextEncodingRun TextRange TextRangeArray TimeBaseRecord TimeRecord TogglePB TokenBlock
	TokenRec TrakTable TrakTableData TrakTableEntry UnicodeMapping UnsignedWide UntokenTable
	VDGammaRecord Vector128 VectorInformationPowerPC VersRec VoiceDescription VoiceFileInfo
	VoiceSpec VolMountInfoHeader VolumeMountInfoHeader WideChar WideCharArr WritingCode
	XLibContainerHeader XLibExportedSymbol
	`
		.trim()
		.split(/\s+/),
);

/** The tags that come in families (`NSRange`-like prefixes, `KernTable`). */
const APPLE_TAG_FAMILIES =
	/^(?:(?:AE|AFP|AIFF|ALMX|ATS|AU|AX|BT|CA|CF|CG|CI|CK|CL|CM|CS|CT|CV|DCS|FM|FS|HFS|IC|IO|IOSurface|KC|LS|MD|MIDI|MP|MTL|NS|PEF|PM|QL|ROTA|SCS|SFNT|SK|SSL|ST|STX|TEC|UC|UI|UN|UT|WS)[A-Z]\w*[a-z0-9]|(?:BigEndian|Bsln|Component|Fndr|Just|Kern|Kerx|Lcar|Mort|Morx|Opaque|Opbd|Sec)[A-Z])/;

export function is_apple_tag(name: string): boolean {
	return APPLE_TAGS.has(name) || APPLE_TAG_FAMILIES.test(name);
}

/**
 * C that gives each of the program's `types` named like an Apple tag another
 * name from here on, generated and raw code alike. It goes after the framework
 * imports, which keep Apple's meaning of it, and before the types.
 */
export function rename_apple_tags(types: Iterable<string>): string {
	const names = [...new Set(types)].filter(is_apple_tag).sort();
	return names.map((name) => `#define ${name} nm_${name}\n`).join("");
}
